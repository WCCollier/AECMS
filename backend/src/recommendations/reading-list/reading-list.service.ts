import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogService } from '../../audit/audit.service';
import { lockGraphShared } from '../identity/db-state';
import { authorKey, matchKey, normTitle } from '../identity/normalize';
import { RecommendationsService } from '../recommendations.service';
import { ImportDto, ImportItemDto, UpdateItemDto } from './dto';
import { readingListError } from './reading-list.errors';
import { IMPORT_MAX_ITEMS, RETENTION_LIMIT, RETENTION_MONTHS, SOURCE_KEY_UNMATCHED } from './reading-list.constants';
import { applyImportRating, cleanIdentifiers, cleanText, dayString, mergeCollidingRows, toDate } from './reading-list.rules';

type Tx = Prisma.TransactionClient;
type Row = Prisma.UserReadingItemGetPayload<object>;
type NodeLite = { id: string; slug: string; kind: string; name: string; author_name: string | null; status: string; merged_into_id: string | null; archived_in_wave: number | null };

export type ItemResult = 'created' | 'updated' | 'unchanged' | 'merged' | 'rejected';
export type ItemReason = 'retention_off' | 'retention_limit' | 'node_missing' | 'node_changed' | 'not_a_book' | 'invalid';

const NODE_SELECT = { id: true, slug: true, kind: true, name: true, author_name: true, status: true, merged_into_id: true, archived_in_wave: true } as const;
const IN_TX = { timeout: 30_000, maxWait: 10_000 } as const;

/** The key a client must send for an unmatched book without a Goodreads id. */
export const titleAuthorHash = (title: string, author: string): string => crypto.createHash('sha256').update(`${normTitle(title)}|${authorKey(author)}`).digest('hex');

@Injectable()
export class ReadingListService {
  private readonly logger = new Logger(ReadingListService.name);

  constructor(private prisma: PrismaService, private audit: AuditLogService, private recs: RecommendationsService) {}

  // ── Helpers ────────────────────────────────────────────────────────────────

  private cutoff(): Date {
    const d = new Date();
    d.setMonth(d.getMonth() - RETENTION_MONTHS);
    return d;
  }

  /** 18-month limit on retained unmatched/dismissed rows (lazily per user). */
  private async sweepUser(db: Tx | PrismaService, userId: string): Promise<number> {
    const r = await db.userReadingItem.deleteMany({ where: { user_id: userId, match_state: { in: ['unmatched', 'dismissed'] }, updated_at: { lt: this.cutoff() } } });
    return r.count;
  }

  /** Follows merged_into_id to the survivor (the merge hook flattens, the loop is only a safety net). */
  private async resolveNode(db: Tx | PrismaService, id: string): Promise<NodeLite | null> {
    let node = (await db.recommendationNode.findUnique({ where: { id }, select: NODE_SELECT })) as NodeLite | null;
    for (let i = 0; node && node.status === 'merged' && node.merged_into_id && i < 5; i++) {
      node = (await db.recommendationNode.findUnique({ where: { id: node.merged_into_id }, select: NODE_SELECT })) as NodeLite | null;
    }
    return node && node.status !== 'merged' ? node : null;
  }

  private async recommendationsPath(): Promise<string> {
    try {
      return (await this.recs.getBackingPage())?.path ?? '/recommendations';
    } catch {
      return '/recommendations';
    }
  }

  private serializeItem(row: Row & { node: NodeLite | null }, node?: NodeLite | null) {
    const n = node ?? row.node;
    return {
      id: row.id,
      node: n ? { id: n.id, slug: n.slug, name: n.name, author: n.author_name, status: n.status, archived_in_wave: n.archived_in_wave } : null,
      rating: row.rating,
      rating_source: row.rating_source,
      read_at: dayString(row.read_at),
      source: row.source,
      match_method: row.match_method,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
    };
  }

  // ── Reads ──────────────────────────────────────────────────────────────────

  async getList(userId: string, includeUnmatched: boolean) {
    await this.sweepUser(this.prisma, userId);
    const [rows, profile] = await Promise.all([
      this.prisma.userReadingItem.findMany({ where: { user_id: userId }, include: { node: { select: NODE_SELECT } }, orderBy: [{ updated_at: 'desc' }, { id: 'asc' }] }),
      this.prisma.userReadingProfile.findUnique({ where: { user_id: userId } }),
    ]);
    const items: ReturnType<ReadingListService['serializeItem']>[] = [];
    let archived = 0;
    for (const r of rows.filter((x) => x.match_state === 'matched')) {
      let node = r.node as NodeLite | null;
      if (node && node.status === 'merged') node = await this.resolveNode(this.prisma, node.id);
      if (node?.status === 'archived') archived++;
      items.push(this.serializeItem(r as any, node));
    }
    const unmatchedRows = rows.filter((x) => x.match_state !== 'matched');
    const body: Record<string, unknown> = {
      items,
      counts: { matched: items.length - archived, archived, unmatched: unmatchedRows.length },
      profile: {
        keep_unmatched: profile?.keep_unmatched ?? false,
        consented_at: profile?.consented_at?.toISOString() ?? null,
        last_import_at: profile?.last_import_at?.toISOString() ?? null,
        last_import_source: profile?.last_import_source ?? null,
      },
      recommendations_path: await this.recommendationsPath(),
      ...(await this.selfState(this.prisma, profile)),
    };
    if (includeUnmatched && profile?.keep_unmatched) {
      body.unmatched = unmatchedRows.map((r) => ({ id: r.id, match_state: r.match_state, title: r.title, author: r.author, rating: r.rating, read_at: dayString(r.read_at), source: r.source }));
    }
    return body;
  }

  async getSummary(userId: string) {
    const [rows, profile] = await Promise.all([
      this.prisma.userReadingItem.findMany({ where: { user_id: userId, match_state: 'matched' }, select: { node: { select: { status: true } } } }),
      this.prisma.userReadingProfile.findUnique({ where: { user_id: userId } }),
    ]);
    return {
      enabled: true,
      total: rows.length,
      archived: rows.filter((r) => r.node?.status === 'archived').length,
      last_import_at: profile?.last_import_at?.toISOString() ?? null,
      recommendations_path: await this.recommendationsPath(),
    };
  }

  // ── "This is me" (self node) ───────────────────────────────────────────────

  /**
   * The books a person recommended or reviewed: their ACTIVE endorsement edges (reviewed-positively, recommends, blurbed) to
   * ACTIVE books. Authorship / co-publishes edges are deliberately left out: a book someone wrote is not a book they read
   * and reviewed, so it is never offered for seeding (the client still keeps their own books out of their Next Reads).
   */
  private async selfBooks(db: Tx | PrismaService, selfNodeId: string): Promise<NodeLite[]> {
    const edges = await db.recommendationEdge.findMany({
      where: {
        source_node_id: selfNodeId,
        status: 'active',
        relation: { not: 'co-publishes' },
        edge_type: { not: 'authorship' },
        target: { kind: 'book', status: 'active' },
      },
      select: { target: { select: NODE_SELECT } },
    });
    const byId = new Map<string, NodeLite>();
    for (const e of edges) byId.set(e.target.id, e.target as NodeLite);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** `self_node` and `unmarked_self_books` for the list response and every self-node action. */
  private async selfState(db: Tx | PrismaService, profile: { user_id: string; self_node_id: string | null; self_node_dismissed_ids: string[] } | null) {
    if (!profile?.self_node_id) return { self_node: null, unmarked_self_books: [] as { id: string; slug: string; name: string; author: string | null }[] };
    const node = await this.resolveNode(db, profile.self_node_id);
    if (!node) return { self_node: null, unmarked_self_books: [] };
    const self_node = { id: node.id, slug: node.slug, name: node.name, kind: node.kind, status: node.status };
    // A linked node that is no longer active (archived) is shown as such and offers nothing.
    if (node.status !== 'active') return { self_node, unmarked_self_books: [] };
    const [books, have] = await Promise.all([
      this.selfBooks(db, node.id),
      db.userReadingItem.findMany({ where: { user_id: profile.user_id, match_state: 'matched', node_id: { not: null } }, select: { node_id: true } }),
    ]);
    const haveIds = new Set(have.map((h) => h.node_id));
    const dismissed = new Set(profile.self_node_dismissed_ids);
    const unmarked_self_books = books.filter((b) => !haveIds.has(b.id) && !dismissed.has(b.id)).map((b) => ({ id: b.id, slug: b.slug, name: b.name, author: b.author_name }));
    return { self_node, unmarked_self_books };
  }

  /** PUT: link, switch or (null) unlink. The graph lock keeps a concurrent merge from racing the validation. */
  async setSelfNode(userId: string, nodeId: string | null) {
    const profile = await this.prisma.$transaction(async (tx) => {
      await lockGraphShared(tx);
      if (nodeId === null) {
        // Unlinking keeps every reading-list row; a user without a profile row has nothing to clear.
        await tx.userReadingProfile.updateMany({ where: { user_id: userId }, data: { self_node_id: null, self_node_dismissed_ids: [] } });
        return tx.userReadingProfile.findUnique({ where: { user_id: userId } });
      }
      const node = await this.resolveNode(tx, nodeId); // a merged id resolves to its survivor, as everywhere else in the reading list
      if (!node) throw readingListError(404, 'node_not_found', 'Node not found');
      if (node.kind !== 'reviewer' && node.kind !== 'author') throw readingListError(400, 'not_a_person', 'Only a reviewer or an author can be linked as you');
      if (node.status !== 'active') throw readingListError(409, 'node_changed', 'This node is no longer in the graph', { status: node.status });
      const prev = await tx.userReadingProfile.findUnique({ where: { user_id: userId }, select: { self_node_id: true } });
      const same = prev?.self_node_id === node.id;
      return tx.userReadingProfile.upsert({
        where: { user_id: userId },
        create: { user_id: userId, self_node_id: node.id, self_node_dismissed_ids: [] },
        // Re-linking the same node keeps the "Not now" list; a different node starts clean.
        update: { self_node_id: node.id, ...(same ? {} : { self_node_dismissed_ids: [] }) },
      });
    }, IN_TX);
    await this.audit.log({
      event_type: nodeId === null ? 'recommendations.self_node_unlinked' : 'recommendations.self_node_linked',
      user_id: userId,
      resource_type: 'user_reading_list',
      resource_id: userId,
      metadata: { node_id: profile?.self_node_id ?? null },
    });
    return this.selfState(this.prisma, profile);
  }

  /**
   * Seeds the unmarked self-node books as read. Create-if-absent only: an existing row (and its rating) is never touched,
   * and a concurrent request that wins the unique index just makes this one skip the book. Rows use source/method `manual`,
   * exactly like the per-book "I've read this" control, so nothing that reads `source` needs to know a new value.
   */
  async markSelfBooksRead(userId: string, nodeIds?: string[]) {
    const out = await this.prisma.$transaction(async (tx) => {
      await lockGraphShared(tx);
      const profile = await tx.userReadingProfile.findUnique({ where: { user_id: userId } });
      if (!profile?.self_node_id) throw readingListError(409, 'no_self_node', 'Link yourself to a node first');
      const node = await this.resolveNode(tx, profile.self_node_id);
      if (!node || node.status !== 'active') throw readingListError(409, 'node_changed', 'The node you linked is no longer in the graph', { status: node?.status ?? 'missing' });
      const books = await this.selfBooks(tx, node.id);
      let wanted: NodeLite[];
      let rejected = 0;
      if (nodeIds) {
        const eligible = new Map(books.map((b) => [b.id, b]));
        const ids = [...new Set(nodeIds)];
        wanted = ids.flatMap((id) => (eligible.has(id) ? [eligible.get(id) as NodeLite] : []));
        rejected = ids.length - wanted.length; // not a book this person recommended: never seeded
      } else {
        const dismissed = new Set(profile.self_node_dismissed_ids);
        wanted = books.filter((b) => !dismissed.has(b.id));
      }
      const created = wanted.length
        ? (
            await tx.userReadingItem.createMany({
              data: wanted.map((b) => ({ user_id: userId, node_id: b.id, source_key: `n:${b.id}`, status: 'read', source: 'manual', match_method: 'manual', match_state: 'matched' })),
              skipDuplicates: true,
            })
          ).count
        : 0;
      return { created, already_present: wanted.length - created, rejected, profile };
    }, IN_TX);
    await this.audit.log({
      event_type: 'recommendations.self_node_books_marked_read',
      user_id: userId,
      resource_type: 'user_reading_list',
      resource_id: userId,
      metadata: { created: out.created, already_present: out.already_present, rejected: out.rejected },
    });
    return { created: out.created, already_present: out.already_present, rejected: out.rejected, ...(await this.selfState(this.prisma, out.profile)) };
  }

  /** "Not now": remembers the books on offer so the prompt stays quiet; books added in a later wave are not in the set and still surface. */
  async dismissSelfBooks(userId: string, nodeIds?: string[]) {
    const profile = await this.prisma.$transaction(async (tx) => {
      const p = await tx.userReadingProfile.findUnique({ where: { user_id: userId } });
      if (!p?.self_node_id) throw readingListError(409, 'no_self_node', 'Link yourself to a node first');
      const state = await this.selfState(tx, p);
      const offered = new Set(state.unmarked_self_books.map((b) => b.id));
      const ids = nodeIds ? nodeIds.filter((id) => offered.has(id)) : [...offered];
      if (!ids.length) return p;
      return tx.userReadingProfile.update({ where: { user_id: userId }, data: { self_node_dismissed_ids: [...new Set([...p.self_node_dismissed_ids, ...ids])] } });
    }, IN_TX);
    return this.selfState(this.prisma, profile);
  }

  // ── Single item ────────────────────────────────────────────────────────────

  async putItem(userId: string, nodeId: string, dto: UpdateItemDto) {
    const result = await this.prisma.$transaction(async (tx) => {
      await lockGraphShared(tx);
      const node = await this.resolveNode(tx, nodeId);
      if (!node) throw readingListError(404, 'item_not_found', 'Book not found');
      if (node.kind !== 'book') throw readingListError(400, 'not_a_book', 'Only books can be marked as read');
      const existing = await tx.userReadingItem.findUnique({ where: { user_id_node_id: { user_id: userId, node_id: node.id } } });
      if (node.status === 'archived' && !existing) {
        throw readingListError(409, 'node_changed', 'This book is no longer in the graph', { status: 'archived', archived_in_wave: node.archived_in_wave, has_item: false });
      }
      const data: Prisma.UserReadingItemUncheckedUpdateInput = {};
      if (dto.rating !== undefined) {
        data.rating = dto.rating;
        data.rating_source = dto.rating === null ? null : 'manual';
      }
      if (dto.read_at !== undefined) {
        const d = dto.read_at === null ? null : toDate(dto.read_at);
        if (dto.read_at !== null && !d) throw readingListError(400, 'invalid', 'read_at must be a real date (YYYY-MM-DD)');
        data.read_at = d;
      }
      let row: Row;
      if (existing) row = Object.keys(data).length ? await tx.userReadingItem.update({ where: { id: existing.id }, data }) : existing;
      else {
        row = await tx.userReadingItem.create({
          data: {
            user_id: userId,
            node_id: node.id,
            source_key: `n:${node.id}`,
            status: 'read',
            rating: (data.rating as number | null | undefined) ?? null,
            rating_source: (data.rating_source as string | null | undefined) ?? null,
            read_at: (data.read_at as Date | null | undefined) ?? null,
            source: 'manual',
            match_method: 'manual',
            match_state: 'matched',
          },
        });
      }
      return { item: this.serializeItem({ ...row, node } as any, node), resolved_node_id: node.id };
    }, IN_TX);
    return result;
  }

  async deleteItem(userId: string, id: string): Promise<void> {
    const r = await this.prisma.userReadingItem.deleteMany({ where: { id, user_id: userId } });
    if (r.count === 0) throw readingListError(404, 'item_not_found', 'Item not found');
  }

  // ── Import ─────────────────────────────────────────────────────────────────

  async importItems(userId: string, dto: ImportDto) {
    if (dto.items.length > IMPORT_MAX_ITEMS) throw readingListError(400, 'invalid', `At most ${IMPORT_MAX_ITEMS} items per request`);
    const replaceEdited = dto.replace_edited_ratings === true;
    const totals = { created: 0, updated: 0, unchanged: 0, merged: 0, rejected: 0, ratings_replaced: 0 };
    const results: { source_key: string; result: ItemResult; reason?: ItemReason }[] = [];

    await this.prisma.$transaction(async (tx) => {
      await lockGraphShared(tx);
      const profile = await tx.userReadingProfile.findUnique({ where: { user_id: userId } });
      const keep = !!profile?.keep_unmatched;
      await this.sweepUser(tx, userId);
      const rows = await tx.userReadingItem.findMany({ where: { user_id: userId } });
      const byNode = new Map<string, Row>();
      const byKey = new Map<string, Row>();
      let retained = 0;
      for (const r of rows) {
        byKey.set(r.source_key, r);
        if (r.node_id) byNode.set(r.node_id, r);
        if (r.match_state !== 'matched') retained++;
      }
      const nodeCache = new Map<string, NodeLite | null>();
      const node = async (id: string) => {
        if (!nodeCache.has(id)) nodeCache.set(id, await this.resolveNode(tx, id));
        return nodeCache.get(id) ?? null;
      };
      const seen = new Set<string>();
      const ctx = { tx, userId, keep, replaceEdited, byNode, byKey, node, seen, retained: () => retained, bump: (n: number) => void (retained += n), totals };

      for (const it of dto.items) {
        const r = await this.importOne(ctx, it);
        totals[r.result]++;
        results.push(r);
      }
      const source = dto.items.find((i) => i.source)?.source ?? null;
      await tx.userReadingProfile.upsert({
        where: { user_id: userId },
        create: { user_id: userId, last_import_at: new Date(), last_import_source: source },
        update: { last_import_at: new Date(), last_import_source: source },
      });
    }, IN_TX);

    await this.audit.log({
      event_type: 'recommendations.reading_list_imported',
      user_id: userId,
      resource_type: 'user_reading_list',
      resource_id: userId,
      metadata: { items: dto.items.length, ...totals },
    });
    return { results, totals };
  }

  private async importOne(
    c: {
      tx: Tx; userId: string; keep: boolean; replaceEdited: boolean; byNode: Map<string, Row>; byKey: Map<string, Row>;
      node: (id: string) => Promise<NodeLite | null>; seen: Set<string>; retained: () => number; bump: (n: number) => void;
      totals: { ratings_replaced: number };
    },
    it: ImportItemDto,
  ): Promise<{ source_key: string; result: ItemResult; reason?: ItemReason }> {
    const rej = (reason: ItemReason, key = it.source_key ?? '') => ({ source_key: key, result: 'rejected' as const, reason });
    const incoming = it.rating && it.rating >= 1 && it.rating <= 5 ? it.rating : null;
    const readAt = it.read_at ? toDate(it.read_at) : null;
    if (it.read_at && !readAt) return rej('invalid');

    // ── Matched ──
    if (it.match_state === 'matched') {
      if (!it.node_id) return rej('invalid');
      if ((it.title ?? null) !== null || (it.author ?? null) !== null || (it.identifiers ?? null) !== null) return rej('invalid');
      if (it.source_key && it.source_key !== `n:${it.node_id}`) return rej('invalid');
      if (it.replaces_source_key && !SOURCE_KEY_UNMATCHED.test(it.replaces_source_key)) return rej('invalid');
      const node = await c.node(it.node_id);
      if (!node) return rej('node_missing');
      if (node.kind !== 'book') return rej('not_a_book', `n:${node.id}`);
      const key = `n:${node.id}`;
      const existing = c.byNode.get(node.id);
      if (node.status === 'archived' && !existing) return rej('node_changed', key);
      const repl = it.replaces_source_key ? c.byKey.get(it.replaces_source_key) : undefined;
      const replRow = repl && repl.match_state !== 'matched' ? repl : undefined;
      const dup = c.seen.has(key);
      c.seen.add(key);

      if (existing) {
        const outcome = applyImportRating(existing, incoming, c.replaceEdited);
        const data: Prisma.UserReadingItemUncheckedUpdateInput = {};
        if (outcome.changed) {
          data.rating = outcome.rating;
          data.rating_source = outcome.rating_source;
          if (outcome.replacedManual) c.totals.ratings_replaced++;
        }
        if (readAt && !existing.read_at) data.read_at = readAt;
        let changed = Object.keys(data).length > 0;
        if (changed) {
          const updated = await c.tx.userReadingItem.update({ where: { id: existing.id }, data });
          c.byKey.set(key, updated);
          c.byNode.set(node.id, updated);
        }
        if (replRow) {
          await c.tx.userReadingItem.delete({ where: { id: replRow.id } });
          c.byKey.delete(replRow.source_key);
          c.bump(-1);
          changed = true;
        }
        return { source_key: key, result: replRow || (dup && changed) ? 'merged' : changed ? 'updated' : 'unchanged' };
      }

      if (replRow) {
        const outcome = applyImportRating(replRow, incoming, c.replaceEdited);
        const updated = await c.tx.userReadingItem.update({
          where: { id: replRow.id },
          data: {
            node_id: node.id, source_key: key, match_state: 'matched', match_method: it.match_method ?? 'fuzzy_confirmed',
            title: null, author: null, identifiers: Prisma.DbNull, rating: outcome.rating, rating_source: outcome.rating_source,
            read_at: replRow.read_at ?? readAt,
          },
        });
        c.byKey.delete(replRow.source_key);
        c.byKey.set(key, updated);
        c.byNode.set(node.id, updated);
        c.bump(-1);
        return { source_key: key, result: 'updated' };
      }

      const created = await c.tx.userReadingItem.create({
        data: {
          user_id: c.userId, node_id: node.id, source_key: key, status: 'read', rating: incoming, rating_source: incoming ? 'import' : null,
          read_at: readAt, source: it.source, match_method: it.match_method ?? null, match_state: 'matched',
        },
      });
      c.byKey.set(key, created);
      c.byNode.set(node.id, created);
      return { source_key: key, result: 'created' };
    }

    // ── Unmatched / dismissed ──
    const key = it.source_key ?? '';
    if (it.node_id || (it.replaces_source_key ?? null) !== null) return rej('invalid');
    if (!SOURCE_KEY_UNMATCHED.test(key)) return rej('invalid');
    const title = cleanText(it.title, 300);
    const author = cleanText(it.author, 200);
    if (!title) return rej('invalid');
    if (key.startsWith('tk:') && key.slice(3) !== titleAuthorHash(title, author)) return rej('invalid');
    const ids = cleanIdentifiers(it.identifiers);
    if (ids === 'invalid') return rej('invalid');
    if (!c.keep) return rej('retention_off');
    const existing = c.byKey.get(key);
    c.seen.add(key);
    if (!existing) {
      if (c.retained() >= RETENTION_LIMIT) return rej('retention_limit');
      const created = await c.tx.userReadingItem.create({
        data: {
          user_id: c.userId, node_id: null, source_key: key, status: 'read', rating: incoming, rating_source: incoming ? 'import' : null, read_at: readAt,
          source: it.source, match_method: null, match_state: it.match_state, title, author: author || null, identifiers: ids ?? Prisma.DbNull,
        },
      });
      c.byKey.set(key, created);
      c.bump(1);
      return { source_key: key, result: 'created' };
    }
    const outcome = applyImportRating(existing, incoming, c.replaceEdited);
    const data: Prisma.UserReadingItemUncheckedUpdateInput = {};
    if (outcome.changed) {
      data.rating = outcome.rating;
      data.rating_source = outcome.rating_source;
      if (outcome.replacedManual) c.totals.ratings_replaced++;
    }
    if (readAt && !existing.read_at) data.read_at = readAt;
    if (existing.match_state !== it.match_state) data.match_state = it.match_state;
    if (!Object.keys(data).length) return { source_key: key, result: 'unchanged' };
    c.byKey.set(key, await c.tx.userReadingItem.update({ where: { id: existing.id }, data }));
    return { source_key: key, result: 'updated' };
  }

  // ── Profile and purge ──────────────────────────────────────────────────────

  async setProfile(userId: string, keepUnmatched: boolean) {
    let deleted = 0;
    const profile = await this.prisma.$transaction(async (tx) => {
      const prev = await tx.userReadingProfile.findUnique({ where: { user_id: userId } });
      if (!keepUnmatched) {
        deleted = (await tx.userReadingItem.deleteMany({ where: { user_id: userId, match_state: { in: ['unmatched', 'dismissed'] } } })).count;
      }
      return tx.userReadingProfile.upsert({
        where: { user_id: userId },
        create: { user_id: userId, keep_unmatched: keepUnmatched, consented_at: keepUnmatched ? new Date() : null },
        update: { keep_unmatched: keepUnmatched, ...(keepUnmatched && !prev?.consented_at ? { consented_at: new Date() } : {}) },
      });
    });
    await this.audit.log({
      event_type: 'recommendations.reading_list_profile_changed',
      user_id: userId,
      resource_type: 'user_reading_list',
      resource_id: userId,
      metadata: { keep_unmatched: keepUnmatched, deleted_unmatched: deleted },
    });
    return {
      profile: {
        keep_unmatched: profile.keep_unmatched,
        consented_at: profile.consented_at?.toISOString() ?? null,
        last_import_at: profile.last_import_at?.toISOString() ?? null,
        last_import_source: profile.last_import_source,
      },
      deleted_unmatched: deleted,
    };
  }

  async purge(userId: string, confirm: boolean) {
    if (!confirm) throw readingListError(400, 'confirmation_required', 'Pass confirm=true to delete your reading list');
    const [items] = await this.prisma.$transaction([
      this.prisma.userReadingItem.deleteMany({ where: { user_id: userId } }),
      this.prisma.userReadingProfile.deleteMany({ where: { user_id: userId } }),
    ]);
    await this.audit.log({
      event_type: 'recommendations.reading_list_purged',
      user_id: userId,
      resource_type: 'user_reading_list',
      resource_id: userId,
      metadata: { deleted_items: items.count },
    });
    return { deleted_items: items.count };
  }

  // ── Publish-time housekeeping (hook) ───────────────────────────────────────

  /** Deletes expired unmatched rows for everyone, then rematches retained rows of opted-in users (identifier, then match_key; never fuzzy). */
  async housekeeping(): Promise<{ swept: number; rematched: number }> {
    const swept = (await this.prisma.userReadingItem.deleteMany({ where: { match_state: { in: ['unmatched', 'dismissed'] }, updated_at: { lt: this.cutoff() } } })).count;
    const rows = await this.prisma.userReadingItem.findMany({ where: { match_state: 'unmatched', user: { reading_profile: { keep_unmatched: true } } }, take: 5000 });
    if (!rows.length) return { swept, rematched: 0 };

    const books = await this.prisma.recommendationNode.findMany({ where: { kind: 'book', status: 'active' }, select: { id: true, match_key: true } });
    const byMatch = new Map<string, string[]>();
    for (const b of books) byMatch.set(b.match_key, [...(byMatch.get(b.match_key) ?? []), b.id]);
    const idents = await this.prisma.recommendationIdentifier.findMany({
      where: { kind: { in: ['isbn', 'asin', 'goodreads_book_id'] }, node: { kind: 'book', status: 'active' } },
      select: { kind: true, value_norm: true, node_id: true },
    });
    const byIdent = new Map<string, Set<string>>();
    for (const i of idents) {
      const k = `${i.kind}|${i.value_norm}`;
      byIdent.set(k, (byIdent.get(k) ?? new Set()).add(i.node_id));
    }
    let rematched = 0;
    for (const row of rows) {
      const nodeIds = new Set<string>();
      const ids = (row.identifiers ?? {}) as Record<string, string[]>;
      for (const [kind, vals] of Object.entries(ids)) {
        for (const v of vals) for (const id of byIdent.get(`${kind}|${v}`) ?? []) nodeIds.add(id);
      }
      let method = 'identifier';
      let target: string | null = nodeIds.size === 1 ? [...nodeIds][0] : null;
      if (!target && nodeIds.size === 0) {
        const hits = byMatch.get(matchKey('book', row.title ?? '', row.author ?? '')) ?? [];
        if (hits.length === 1) {
          target = hits[0];
          method = 'title_author';
        }
      }
      if (!target) continue;
      try {
        await this.prisma.$transaction(async (tx) => {
          await lockGraphShared(tx);
          const existing = await tx.userReadingItem.findUnique({ where: { user_id_node_id: { user_id: row.user_id, node_id: target as string } } });
          if (existing) {
            const merged = mergeCollidingRows(existing, row);
            await tx.userReadingItem.update({ where: { id: existing.id }, data: { rating: merged.rating, rating_source: merged.rating_source, read_at: merged.read_at } });
            await tx.userReadingItem.delete({ where: { id: row.id } });
          } else {
            await tx.userReadingItem.update({
              where: { id: row.id },
              data: { node_id: target as string, source_key: `n:${target}`, match_state: 'matched', match_method: method, title: null, author: null, identifiers: Prisma.DbNull },
            });
          }
        }, IN_TX);
        rematched++;
      } catch (err) {
        this.logger.warn(`Rematch of one retained row failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { swept, rematched };
  }
}

