import { BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { EMAIL_PROVIDER } from '../email/email.interface';
import type { EmailProvider } from '../email/email.interface';
import { ReadingListMode } from './reading-list/reading-list.constants';
import { Dataset, DatasetDiff, DatasetNode, computeStats, diffDatasets, parseDataset } from './dataset.schema';
import { ALL_SUGGESTION_STATUSES, CreateSuggestionDto } from './dto';
import { normalizeUrlForCompare, sanitizePlainText, validateAndNormalizeReferenceUrl } from './url-hygiene';
import { ApplyFailedError } from './identity/apply-dataset';
import { GraphStateRow, bumpRevision, loadState, lockDraftCreation, lockGraph, nextPublishWave, readGraphState } from './identity/db-state';
import { StoredImportPlan, readStoredPlan } from './identity/import-plan';
import { datasetContentHash } from './dataset-hash';
import { planApply } from './identity/plan-apply';
import { toPublicPayload } from './identity/public-payload';
import { GraphEngine, apiError, publicPlan } from './graph-engine.service';

export const MODULE_KEY = 'recommendations';

/** Optional versioning metadata a client may send with a dataset (all additive; `{ dataset }` alone still works). */
export interface DraftMeta {
  label?: string | null;
  summary?: string | null;
  base_revision?: number | null;
  base_dataset_id?: string | null;
  supersedes_draft_id?: string | null;
  client_run_id?: string | null;
}

export type BaseStatus = 'current' | 'stale_soft' | 'stale_hard' | 'unknown';

/** `unknown` = legacy draft (no base). `stale_hard` = another publish happened since the base. `stale_soft` = only merges / identifier edits / backfills. */
export function baseStatusOf(base: number | null | undefined, state: { revision: number; last_publish_revision: number }): BaseStatus {
  if (base === null || base === undefined) return 'unknown';
  if (base < state.last_publish_revision) return 'stale_hard';
  if (base < state.revision) return 'stale_soft';
  return 'current';
}

/** Only a draft can be published. Restoring an archived dataset is an explicit, forward-only Phase B action. */
export function assertPublishable(status: string): void {
  if (status === 'draft') return;
  const why: Record<string, [string, string]> = {
    published: ['already_published', 'Dataset is already published'],
    archived: ['archived_not_publishable', 'An archived dataset cannot be published again. Submit it as a new draft instead.'],
    superseded: ['draft_superseded', 'This draft was superseded by a newer draft and cannot be published.'],
  };
  const [code, message] = why[status] ?? ['not_a_draft', `Only a draft can be published (this dataset is ${status})`];
  throw apiError(409, code, message);
}

/** Restore lineage of a dataset row, for the publish audit event and response. Empty for an ordinary draft. */
export function lineageOf(row: { restores_dataset_id?: string | null; restores_revision?: number | null }): { restores_dataset_id?: string; restores_revision?: number | null } {
  return row.restores_dataset_id ? { restores_dataset_id: row.restores_dataset_id, restores_revision: row.restores_revision ?? null } : {};
}

/** Only an ARCHIVED dataset can be restored: drafts, superseded drafts and the live dataset are rejected with a clear 409. */
export function assertRestorable(status: string): void {
  if (status === 'archived') return;
  const why: Record<string, [string, string]> = {
    published: ['restore_published', 'This is the live dataset; there is nothing to restore.'],
    draft: ['restore_draft', 'A draft is not history. Publish it, or delete it and upload again.'],
    superseded: ['restore_superseded', 'A superseded draft was replaced by a newer one and is not a published version; restore applies to archived (previously published) datasets only.'],
  };
  const [code, message] = why[status] ?? ['restore_invalid_status', `Only an archived dataset can be restored (this dataset is ${status})`];
  throw apiError(409, code, message);
}

const trimOrNull = (v: unknown, max: number, field: string): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new BadRequestException(`${field} must be a string`);
  const t = v.trim();
  if (!t) return null;
  if (t.length > max) throw new BadRequestException(`${field} must be at most ${max} characters`);
  if (HTML_TAG.test(t)) throw new BadRequestException(`${field} must be plain text (no HTML)`);
  return t;
};

export function validateDraftMeta(m: DraftMeta): {
  label: string | null; summary: string | null; base_revision: number | null; base_dataset_id: string | null; supersedes_draft_id: string | null; client_run_id: string | null;
} {
  let base_revision: number | null = null;
  if (m.base_revision !== undefined && m.base_revision !== null) {
    if (!Number.isInteger(m.base_revision) || m.base_revision < 0) throw new BadRequestException('base_revision must be a non-negative integer');
    base_revision = m.base_revision;
  }
  return {
    label: trimOrNull(m.label, 120, 'label'),
    summary: trimOrNull(m.summary, 2000, 'summary'),
    base_revision,
    base_dataset_id: trimOrNull(m.base_dataset_id, 64, 'base_dataset_id'),
    supersedes_draft_id: trimOrNull(m.supersedes_draft_id, 64, 'supersedes_draft_id'),
    client_run_id: trimOrNull(m.client_run_id, 120, 'client_run_id'),
  };
}
export const RATE_LIMIT_MAX = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

/** Every recommendation_datasets column except `payload` (the list endpoint only needs the payload of drafts and the published row). */
const DATASET_LIST_SELECT = {
  id: true, wave: true, generated_at: true, status: true, stats: true, created_by: true, published_by: true, published_at: true,
  applied_at: true, import_plan: true, import_report: true, label: true, content_hash: true, base_revision: true, base_dataset_id: true,
  supersedes_id: true, published_revision: true, summary: true, client_run_id: true, restores_dataset_id: true, restores_revision: true,
  created_at: true, updated_at: true,
} as const;

const HTML_TAG = /<\/?[a-z!][^>]*>/i;
const ci = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** The only suggestion fields the bot may see: never the legacy free-text note or the IP hash. */
export const AGENT_SUGGESTION_SELECT = {
  id: true,
  status: true,
  created_at: true,
  book_title: true,
  author_name: true,
  recommended_by: true,
  reference_url: true,
  matched_anchor_node_id: true,
  triage_reason: true,
  triaged_at: true,
  applied_in_wave: true,
  resulting_edge_id: true,
} as const;

export interface SuggestionTriageInput {
  status: string;
  triage_reason?: string;
  applied_in_wave?: number;
  resulting_edge_id?: string;
}

/** RFC 4180 field, plus a leading quote on formula-looking text so spreadsheets do not run it. */
export function csvField(value: unknown): string {
  let s = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);
  private readonly hits = new Map<string, number[]>();

  constructor(
    private prisma: PrismaService,
    private audit: AuditLogService,
    @Inject(EMAIL_PROVIDER) private email: EmailProvider,
    @Optional() private engine?: GraphEngine,
  ) {}

  // ── Backing CMS page (single-switch visibility gate) ─────────────────────

  /** The CMS Page that mounts this module, with its full nested public path; null when none. */
  async getBackingPage() {
    const page = await this.prisma.page.findFirst({
      where: { module_key: MODULE_KEY, deleted_at: null },
      select: { id: true, slug: true, title: true, status: true, visibility: true, parent_id: true },
    });
    if (!page) return null;
    const segments = [page.slug];
    let parentId = page.parent_id;
    for (let depth = 0; parentId && depth < 5; depth++) {
      const parent = await this.prisma.page.findUnique({ where: { id: parentId }, select: { slug: true, parent_id: true } });
      if (!parent) break;
      segments.unshift(parent.slug);
      parentId = parent.parent_id;
    }
    return {
      id: page.id,
      path: '/' + segments.join('/'),
      slug: page.slug,
      title: page.title,
      status: page.status,
      visibility: page.visibility,
    };
  }

  /**
   * The module is exactly as visible as its CMS page: unpublished or missing => 404;
   * public => anyone; logged_in_only => any signed-in user; admin_only => page managers only.
   * Denied callers get 404 (not 403) so a hidden module is indistinguishable from an absent one.
   * `cacheable` is true only when the answer is identical for every anonymous caller.
   */
  async assertBackingPageAccess(user: { id?: string } | undefined | null, isAdmin: boolean) {
    const page = await this.getBackingPage();
    if (!page || page.status !== 'published') throw new NotFoundException('Not found');
    const allowed =
      page.visibility === 'public' ||
      (page.visibility === 'logged_in_only' && !!user?.id) ||
      (page.visibility === 'admin_only' && isAdmin);
    if (!allowed) throw new NotFoundException('Not found');
    return { page, cacheable: page.visibility === 'public' && !user?.id };
  }

  // ── Public read ───────────────────────────────────────────────────────────

  /** The reading-list kill switch (PRD 17, D1): off | owner | on. Without a graph engine it is always off. */
  async getReadingListMode(): Promise<ReadingListMode> {
    return this.engine ? this.engine.getReadingListMode() : 'off';
  }

  /** The reading-list match index of the published dataset; null when nothing is published or tables are not ready. */
  async getMatchIndex(): Promise<{ etag: string; body: unknown } | { notReady: true } | null> {
    const d = await this.findPublished();
    if (!d || !this.engine) return null;
    const mi = await this.engine.matchIndexFor({ id: d.id, wave: d.wave, payload: d.payload as any });
    return mi ?? { notReady: true };
  }

  private async findPublished() {
    return this.prisma.recommendationDataset.findFirst({
      where: { status: 'published' },
      orderBy: { published_at: 'desc' },
    });
  }

  /**
   * The ONE seam every public read of the graph goes through (PRD 17, 8.1). `dataset` mode serves the stored
   * payload; `tables` mode serves the materialized read model (self-healing). Both pass through toPublicPayload(),
   * so identifiers, aliases, previous_ids and merges never leave the server, and `uid` appears in tables mode only.
   */
  async getPublishedPayload() {
    const d = await this.findPublished();
    if (!d) return null;
    let payload: unknown = null;
    if (this.engine && (await this.engine.getGraphSource()) === 'tables') {
      try {
        payload = await this.engine.publicPayloadFromTables({ id: d.id, wave: d.wave, payload: d.payload as any });
      } catch (err) {
        this.logger.warn(`Tables read failed, serving the dataset payload: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!payload) payload = toPublicPayload(d.payload, 'dataset');
    return { dataset: d, payload };
  }

  async getPublicGraph() {
    const pub = await this.getPublishedPayload();
    if (!pub) return { published: false, dataset: null };
    const d = pub.dataset;
    return {
      published: true,
      dataset: {
        id: d.id,
        wave: d.wave,
        generated_at: d.generated_at,
        published_at: d.published_at,
        payload: pub.payload,
        stats: d.stats,
      },
    };
  }

  // ── Datasets (admin / MCP) ────────────────────────────────────────────────

  /**
   * Validates and stores a draft. Accepts an object or a JSON string.
   *
   * Versioning (Phase A): `wave` stays accepted (the schema requires it) but is only a label here; the server assigns
   * the real wave at publish. The server hashes the validated content (without generated_at / wave); an identical
   * open draft is returned instead of a twin (`deduplicated: true`). `supersedes_draft_id` retires a prior draft
   * (soft: status `superseded`, row kept) and carries its decisions over, unconfirmed.
   *
   * Dedup vs supersede: a hash match never swallows the supersede intent. If the matching draft IS the one named in
   * `supersedes_draft_id` there is nothing to replace (returned as deduplicated, no change). If it is a different
   * draft, the named draft is still superseded, by the existing matching draft (link recorded on it).
   */
  async createDraft(input: unknown, userId?: string, meta: DraftMeta = {}) {
    const parsed = parseDataset(input);
    if (!parsed.ok) throw new BadRequestException({ message: 'Invalid dataset', errors: parsed.errors });
    const data = parsed.data;
    const m = validateDraftMeta(meta);
    const stats = computeStats(data);
    const content_hash = datasetContentHash(data);
    const label = m.label ?? `wave ${data.wave}`;

    const gstate = this.engine ? await readGraphState(this.prisma) : { revision: 0, last_publish_revision: 0, last_dataset_id: null };
    if (m.base_revision !== null && m.base_revision > gstate.revision) {
      throw new BadRequestException({ message: `base_revision ${m.base_revision} is ahead of the live graph revision ${gstate.revision}`, code: 'base_revision_ahead' });
    }
    const base_status = baseStatusOf(m.base_revision, gstate);

    const supersedeTarget = m.supersedes_draft_id ? await this.prisma.recommendationDataset.findUnique({ where: { id: m.supersedes_draft_id }, select: { id: true, status: true } }) : null;
    if (m.supersedes_draft_id) {
      if (!supersedeTarget) throw apiError(404, 'supersede_target_not_found', 'The draft named in supersedes_draft_id does not exist');
      if (supersedeTarget.status !== 'draft') {
        throw apiError(409, 'supersede_invalid', `Only an open draft can be superseded (that dataset is ${supersedeTarget.status})`);
      }
    }

    const published = await this.findPublished();
    const publishedHash = published ? (published as any).content_hash ?? datasetContentHash(published.payload as any) : null;
    const already_live = !!publishedHash && publishedHash === content_hash;

    let row: any;
    let deduplicated = false;
    let superseded_draft_id: string | null = null;
    let carried: { kept: number; dropped: string[] } | null = null;

    // One transaction under a draft-creation advisory lock: the twin lookup and the insert cannot interleave with
    // another identical upload (a separate key from the graph lock, so a long publish never stalls uploads).
    const out = await this.prisma.$transaction(async (tx: any) => {
      await lockDraftCreation(tx);
      // A restore draft is never a dedup target: it carries lineage and a base captured at restore time, and an ordinary
      // upload must keep the base it declared (returning a restore draft would swap in a newer base and weaken the stale guard).
      const twin = await tx.recommendationDataset.findFirst({ where: { status: 'draft', content_hash, restores_dataset_id: null }, orderBy: { created_at: 'asc' } });
      if (twin) {
        let carry: Awaited<ReturnType<RecommendationsService['carryDecisions']>> | null = null;
        if (supersedeTarget && supersedeTarget.id !== twin.id) {
          // The same content is already an open draft: link it as the successor of the named draft.
          const target = await tx.recommendationDataset.findUnique({ where: { id: supersedeTarget.id } });
          if (!target || target.status !== 'draft') throw apiError(409, 'supersede_invalid', 'The draft to supersede is no longer an open draft');
          carry = twin.import_plan ? null : await this.carryDecisions(tx, target.import_plan, data);
          await tx.recommendationDataset.update({ where: { id: target.id }, data: { status: 'superseded' } });
          const patch: Record<string, unknown> = { supersedes_id: twin.supersedes_id ?? target.id };
          if (carry?.plan) patch.import_plan = carry.plan as any;
          await tx.recommendationDataset.update({ where: { id: twin.id }, data: patch });
          return { row: { ...twin, ...patch }, deduplicated: true, superseded: true, carry };
        }
        return { row: twin, deduplicated: true, superseded: false, carry };
      }
      let carry: Awaited<ReturnType<RecommendationsService['carryDecisions']>> | null = null;
      if (supersedeTarget) {
        const target = await tx.recommendationDataset.findUnique({ where: { id: supersedeTarget.id } });
        if (!target || target.status !== 'draft') throw apiError(409, 'supersede_invalid', 'The draft to supersede is no longer an open draft');
        carry = await this.carryDecisions(tx, target.import_plan, data);
        await tx.recommendationDataset.update({ where: { id: target.id }, data: { status: 'superseded' } });
      }
      const created = await tx.recommendationDataset.create({
        data: {
          wave: data.wave,
          generated_at: new Date(data.generated_at),
          status: 'draft',
          payload: data as any,
          stats: stats as any,
          created_by: userId ?? null,
          label,
          content_hash,
          base_revision: m.base_revision,
          base_dataset_id: m.base_dataset_id,
          supersedes_id: supersedeTarget?.id ?? null,
          summary: m.summary,
          client_run_id: m.client_run_id,
          ...(carry?.plan ? { import_plan: carry.plan as any } : {}),
        },
      });
      return { row: created, deduplicated: false, superseded: !!supersedeTarget, carry };
    });
    row = out.row;
    deduplicated = out.deduplicated;
    if (out.superseded && supersedeTarget) {
      superseded_draft_id = supersedeTarget.id;
      carried = out.carry ? { kept: out.carry.kept, dropped: out.carry.dropped } : null;
    }
    if (deduplicated) {
      if (superseded_draft_id) await this.auditSupersede(userId, superseded_draft_id, row.id);
    } else {
      await this.audit.log({
        event_type: 'recommendations.dataset_submitted',
        user_id: userId,
        resource_type: 'recommendation_dataset',
        resource_id: row.id,
        metadata: { wave: data.wave, label, content_hash, base_revision: m.base_revision, supersedes: superseded_draft_id, client_run_id: m.client_run_id, ...stats },
      });
      if (superseded_draft_id) await this.auditSupersede(userId, superseded_draft_id, row.id);
    }

    let apply_plan: ReturnType<typeof publicPlan> | null = null;
    if (this.engine) {
      try {
        apply_plan = publicPlan(await this.engine.previewPlan(row.payload as Dataset, row.import_plan ?? null, 'strict', undefined, baseStatusOf(row.base_revision ?? null, gstate)));
      } catch (err) {
        this.logger.warn(`apply_plan unavailable: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return {
      id: row.id,
      wave: row.wave,
      label: row.label ?? label,
      status: 'draft' as const,
      stats: deduplicated ? row.stats ?? stats : stats,
      deduplicated,
      idempotent: deduplicated,
      already_live,
      superseded_draft_id,
      carried_decisions: carried,
      content_hash,
      base_revision: row.base_revision ?? null,
      base_status,
      graph_revision: gstate.revision,
      diff_vs_published: diffDatasets(data, published ? (published.payload as unknown as Dataset) : null),
      apply_plan,
    };
  }

  private async auditSupersede(userId: string | undefined, supersededId: string, byId: string) {
    await this.audit.log({
      event_type: 'recommendations.dataset_superseded',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: supersededId,
      metadata: { superseded_by: byId },
    });
  }

  /**
   * The decisions of a superseded draft, re-validated against the new snapshot: entries for slugs no longer in it, or
   * pointing at nodes that no longer exist, are dropped. Never confirmed (saved_at / saved_by cleared) and the
   * archive / stale-base acknowledgements are never carried: they described a different snapshot and base.
   */
  private async carryDecisions(tx: any, prevRaw: unknown, data: Dataset): Promise<{ plan: StoredImportPlan | null; kept: number; dropped: string[] }> {
    const prev = readStoredPlan(prevRaw);
    const slugs = new Set(data.nodes.map((n) => n.id));
    const dropped: string[] = [];
    const entries = Object.entries(prev.nodes).filter(([slug]) => {
      if (slugs.has(slug)) return true;
      dropped.push(slug);
      return false;
    });
    const uids = new Set<string>();
    for (const [, d] of entries) {
      if (d.uid) uids.add(d.uid);
      if (d.merge_into) uids.add(d.merge_into);
    }
    const have = new Set<string>();
    if (uids.size) for (const f of await tx.recommendationNode.findMany({ where: { id: { in: [...uids] } }, select: { id: true } })) have.add(f.id);
    const nodes: StoredImportPlan['nodes'] = {};
    for (const [slug, d] of entries) {
      if ((d.uid && !have.has(d.uid)) || (d.merge_into && !have.has(d.merge_into))) dropped.push(slug);
      else nodes[slug] = d;
    }
    const ack = {
      merges: prev.ack.merges.filter((s) => slugs.has(s)),
      reclaim_merged_alias: prev.ack.reclaim_merged_alias.filter((s) => slugs.has(s)),
      mass_archive: false,
      stale_base: false,
    };
    const kept = Object.keys(nodes).length + ack.merges.length + ack.reclaim_merged_alias.length;
    return { plan: kept ? { version: 1, nodes, ack, saved_at: null, saved_by: null } : null, kept, dropped };
  }

  /**
   * Forward-only rollback (D7). Creates a NEW draft whose content is a copy of an ARCHIVED dataset's payload, with
   * lineage (`restores_dataset_id`, `restores_revision` = the source's published_revision, null for legacy rows).
   * The archived row is never modified or re-published. The draft goes through the normal plan / confirm / rehearse /
   * publish pipeline, so when published it gets the next server-assigned wave and a new graph revision.
   *
   *  - Base: the CURRENT live graph revision (and published dataset), read under the graph lock together with the draft
   *    lock, so the operator reviews a diff against today's graph and every stale-base / archive guard applies unchanged.
   *  - Nothing historical is trusted: no import_plan (decisions, acknowledgements) and no rehearsal receipts are copied.
   *  - Merges are irreversible: restoring never un-merges. A slug that was merged away since resolves to the survivor
   *    (shown in the plan's `tombstones.merged_resolved`) and reader FKs are untouched. The response says so.
   *  - Idempotent: one OPEN restore draft per source. A repeated or concurrent request (serialised by the draft-creation
   *    lock) returns the existing draft with `deduplicated: true`; if its base went stale since, the response says so
   *    (delete it and restore again to rebase). This lookup keys on the lineage, NOT on the content hash, so Phase A's
   *    content dedup can neither swallow a restore nor hand back an unrelated ordinary draft (createDraft also never
   *    dedups into a restore draft).
   *  - If a later upload supersedes the restore draft (`supersedes_draft_id`), the restore draft becomes `superseded`
   *    and keeps its lineage as history; the successor is an ordinary draft (its content is the uploader's) linked via
   *    `supersedes_id`. A new restore request then creates a fresh restore draft.
   */
  async restoreDataset(id: string, userId?: string) {
    const src = await this.prisma.recommendationDataset.findUnique({ where: { id } });
    if (!src) throw new NotFoundException('Dataset not found');
    assertRestorable(src.status);
    const parsed = parseDataset(src.payload);
    if (!parsed.ok) {
      throw apiError(422, 'restore_payload_invalid', 'The archived dataset no longer validates against the current schema, so it cannot be restored as is.', { errors: parsed.errors });
    }
    const data = parsed.data;
    const stats = computeStats(data);
    const content_hash = datasetContentHash(data);
    const srcLabel = (src as any).label ?? `wave ${src.wave}`;
    const run = <T>(fn: (tx: any) => Promise<T>): Promise<T> => (this.engine ? this.engine.runInTx(fn as any) : (this.prisma.$transaction(fn as any) as Promise<T>));

    const out = await run(async (tx: any) => {
      await lockDraftCreation(tx);
      if (this.engine) await lockGraph(tx);
      const fresh = await tx.recommendationDataset.findUnique({ where: { id } });
      if (!fresh) throw new NotFoundException('Dataset not found');
      assertRestorable(fresh.status);
      const existing = await tx.recommendationDataset.findFirst({ where: { restores_dataset_id: id, status: 'draft' }, orderBy: { created_at: 'asc' } });
      if (existing) return { row: existing, deduplicated: true };
      const live = await tx.recommendationDataset.findFirst({ where: { status: 'published' }, orderBy: { published_at: 'desc' } });
      const gs = this.engine ? await readGraphState(tx) : null;
      const row = await tx.recommendationDataset.create({
        data: {
          wave: data.wave,
          generated_at: new Date(data.generated_at),
          status: 'draft',
          payload: data as any,
          stats: stats as any,
          created_by: userId ?? null,
          label: `restore of ${srcLabel}`.slice(0, 120),
          content_hash,
          base_revision: gs ? gs.revision : null,
          base_dataset_id: live?.id ?? null,
          summary: `Restores ${srcLabel} (${src.id.slice(0, 8)}${(src as any).published_revision != null ? `, published at r${(src as any).published_revision}` : ''}) as a new draft.`,
          restores_dataset_id: src.id,
          restores_revision: (src as any).published_revision ?? null,
        },
      });
      return { row, deduplicated: false };
    });

    const row: any = out.row;
    if (!out.deduplicated) {
      await this.audit.log({
        event_type: 'recommendations.dataset_restored',
        user_id: userId,
        resource_type: 'recommendation_dataset',
        resource_id: row.id,
        metadata: { restores_dataset_id: src.id, restores_revision: (src as any).published_revision ?? null, source_label: srcLabel, source_wave: src.wave, base_revision: row.base_revision, content_hash },
      });
    }
    const gstate = this.engine ? await readGraphState(this.prisma) : { revision: 0, last_publish_revision: 0, last_dataset_id: null };
    const base_status = this.engine ? baseStatusOf(row.base_revision ?? null, gstate) : ('unknown' as BaseStatus);
    let apply_plan: ReturnType<typeof publicPlan> | null = null;
    if (this.engine) {
      try {
        apply_plan = publicPlan(await this.engine.previewPlan(row.payload as Dataset, row.import_plan ?? null, 'strict', undefined, base_status));
      } catch (err) {
        this.logger.warn(`apply_plan unavailable: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const published = await this.findPublished();
    const publishedHash = published ? (published as any).content_hash ?? datasetContentHash(published.payload as any) : null;
    const resolved = apply_plan?.tombstones?.totals?.merged_resolved ?? 0;
    return {
      id: row.id,
      wave: row.wave,
      label: row.label,
      status: 'draft' as const,
      deduplicated: out.deduplicated,
      restores_dataset_id: src.id,
      restores_revision: (src as any).published_revision ?? null,
      restored_from: { id: src.id, label: srcLabel, wave: src.wave, published_revision: (src as any).published_revision ?? null },
      base_revision: row.base_revision ?? null,
      base_status,
      graph_revision: gstate.revision,
      already_live: !!publishedHash && publishedHash === (row.content_hash ?? content_hash),
      content_hash: row.content_hash ?? content_hash,
      warnings: [
        'Merges cannot be undone by a restore: nodes merged since this version stay merged, and readers keep their saved items.',
        ...(resolved > 0 ? [`${resolved} node${resolved === 1 ? '' : 's'} in this version were merged since and resolve to the surviving node (see the plan).`] : []),
        ...(out.deduplicated ? ['A restore draft for this dataset already exists; it was returned instead of creating another.'] : []),
        ...(out.deduplicated && base_status !== 'current' ? [`That draft's base is ${base_status}: delete it and restore again to rebase on the live graph.`] : []),
      ],
      apply_plan,
    };
  }

  async listDatasets() {
    // Metadata only: payloads are the bulk of each row, and only open drafts (plus the published row, to diff them) use one.
    const metaRows = await this.prisma.recommendationDataset.findMany({
      orderBy: { created_at: 'desc' },
      take: 100,
      select: DATASET_LIST_SELECT,
    });
    const publishedMeta = metaRows.find((r) => r.status === 'published') ?? null;
    const draftIds = metaRows.filter((r) => r.status === 'draft').map((r) => r.id);
    const payloads = new Map<string, unknown>();
    if (draftIds.length) {
      const ids = publishedMeta ? [...draftIds, publishedMeta.id] : draftIds;
      for (const p of await this.prisma.recommendationDataset.findMany({ where: { id: { in: ids } }, select: { id: true, payload: true } })) payloads.set(p.id, p.payload);
    }
    const withPayload = (r: (typeof metaRows)[number]) => ({ ...r, payload: payloads.get(r.id) });
    const rows = metaRows.map(withPayload);
    const published = publishedMeta ? withPayload(publishedMeta) : null;
    let state: Awaited<ReturnType<typeof loadState>> | null = null;
    if (this.engine && rows.some((r) => r.status === 'draft')) {
      try {
        state = await loadState(this.prisma);
      } catch (err) {
        this.logger.warn(`plan_summary unavailable: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    let gstate: GraphStateRow | null = null;
    if (this.engine) {
      try {
        gstate = await readGraphState(this.prisma);
      } catch (err) {
        this.logger.warn(`graph revision unavailable: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const wave = this.engine && rows.some((r) => r.status === 'draft') ? await nextPublishWave(this.prisma).catch(() => null) : null;
    return rows.map((r) => {
      const diff: DatasetDiff | null =
        r.status === 'draft'
          ? diffDatasets(r.payload as unknown as Dataset, published ? (published.payload as unknown as Dataset) : null)
          : null;
      let plan_summary: ReturnType<typeof publicPlan>['summary'] | null = null;
      let plan_blocking: boolean | null = null;
      if (state && r.status === 'draft') {
        try {
          const dataset = wave ? { ...(r.payload as unknown as Dataset), wave } : (r.payload as unknown as Dataset);
          const plan = planApply({ dataset, importPlan: (r as any).import_plan, state, mode: 'strict', baseStatus: gstate ? baseStatusOf((r as any).base_revision ?? null, gstate) : null });
          plan_summary = plan.summary;
          plan_blocking = plan.blocking;
        } catch {
          /* leave null */
        }
      }
      const plan = ((r as any).import_plan ?? null) as { saved_at?: string | null } | null;
      const x = r as any;
      return {
        id: r.id,
        wave: r.wave,
        label: x.label ?? null,
        status: r.status,
        generated_at: r.generated_at,
        published_at: r.published_at,
        stats: r.stats,
        created_at: r.created_at,
        content_hash: x.content_hash ?? null,
        base_revision: x.base_revision ?? null,
        base_dataset_id: x.base_dataset_id ?? null,
        supersedes_id: x.supersedes_id ?? null,
        published_revision: x.published_revision ?? null,
        summary: x.summary ?? null,
        client_run_id: x.client_run_id ?? null,
        restores_dataset_id: x.restores_dataset_id ?? null,
        restores_revision: x.restores_revision ?? null,
        graph_revision: gstate?.revision ?? null,
        base_status: r.status === 'draft' && gstate ? baseStatusOf(x.base_revision ?? null, gstate) : null,
        diff_vs_published: diff,
        plan_summary,
        plan_blocking,
        plan_confirmed: !!plan?.saved_at,
        applied_at: x.applied_at ?? null,
        import_report: x.import_report ?? null,
      };
    });
  }

  /**
   * Publishes a DRAFT. Only `draft` rows qualify: `published`, `archived` and `superseded` rows are rejected (an explicit
   * forward-only restore is Phase B). The server assigns the wave (highest published wave + 1) inside the graph lock.
   */
  async publish(id: string, userId: string) {
    const result = await this.publishInner(id, userId);
    if (this.engine) await this.engine.afterPublish();
    return result;
  }

  private async publishInner(id: string, userId: string) {
    const row = await this.prisma.recommendationDataset.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Dataset not found');
    assertPublishable(row.status);
    const tables = !!this.engine && (await this.engine.getGraphSource()) === 'tables';
    if (this.engine) await this.engine.warmUp();
    return tables ? this.publishTables(row, userId) : this.publishDataset(row, userId);
  }

  /**
   * The checks every publish makes INSIDE the graph lock: the row must still be a draft, and its base must not be stale.
   *   - competing PUBLISH since base_revision  -> hard block (409 stale_base); nothing overrides it
   *   - only admin merges / identifier edits / backfills since base_revision -> needs `ack.stale_base` in the draft's plan
   *   - base_revision null (legacy draft) -> allowed, with a note
   * A backfill or reapply bumps the revision but is not a publish, so it grades like an admin edit (soft): it re-applies
   * the already-published dataset and cannot revert anything a draft was built on.
   */
  private async guardPublish(tx: any, fresh: any): Promise<{ base_status: BaseStatus; notes: string[]; wave: number }> {
    assertPublishable(fresh.status);
    const st = await readGraphState(tx);
    const base_status = baseStatusOf(fresh.base_revision ?? null, st);
    const notes: string[] = [];
    if (base_status === 'stale_hard') {
      throw apiError(409, 'stale_base', `Another dataset was published after this draft's base (draft built on revision ${fresh.base_revision}, last publish at ${st.last_publish_revision}). Re-pull the live graph and submit a new snapshot.`, {
        base_revision: fresh.base_revision, graph_revision: st.revision, last_publish_revision: st.last_publish_revision,
      });
    }
    if (base_status === 'stale_soft') {
      if (!readStoredPlan(fresh.import_plan).ack.stale_base) {
        throw apiError(409, 'stale_base_ack_required', `The graph changed (merges or identifier edits) after this draft's base: revision ${fresh.base_revision} -> ${st.revision}. Review and acknowledge, or submit a fresh snapshot.`, {
          base_revision: fresh.base_revision, graph_revision: st.revision, last_publish_revision: st.last_publish_revision, options: ['ack.stale_base'],
        });
      }
      notes.push('stale_base_acknowledged');
    }
    if (base_status === 'unknown') notes.push('legacy_draft_without_base_revision');
    return { base_status, notes, wave: await nextPublishWave(tx) };
  }

  /** Mode `dataset`: today's exact flip (now under the graph lock, with the guard), then a separate, never-fatal shadow apply (PRD 17, 8.6). */
  private async publishDataset(row: any, userId: string) {
    const id: string = row.id;
    const now = new Date();
    let wave: number;
    let published_revision: number | null = null;
    let guard: { base_status: BaseStatus; notes: string[] } = { base_status: 'unknown', notes: [] };
    let fresh: any = row;
    if (this.engine) {
      const engine = this.engine;
      const res = await engine.runInTx(async (tx) => {
        await lockGraph(tx);
        const f = await tx.recommendationDataset.findUnique({ where: { id } });
        if (!f) throw new NotFoundException('Dataset not found');
        const g = await this.guardPublish(tx, f);
        const revision = await bumpRevision(tx, { publishedDatasetId: id });
        await tx.recommendationDataset.updateMany({ where: { status: 'published' }, data: { status: 'archived' } });
        const updated = await tx.recommendationDataset.update({
          where: { id },
          data: { status: 'published', published_at: now, published_by: userId, wave: g.wave, published_revision: revision },
        });
        return { g, revision, updated };
      });
      wave = res.g.wave;
      published_revision = res.revision;
      guard = res.g;
      fresh = res.updated;
    } else {
      wave = await nextPublishWave(this.prisma);
      await this.prisma.$transaction([
        this.prisma.recommendationDataset.updateMany({ where: { status: 'published' }, data: { status: 'archived' } }),
        this.prisma.recommendationDataset.update({ where: { id }, data: { status: 'published', published_at: now, published_by: userId, wave } }),
      ]);
    }
    await this.audit.log({
      event_type: 'recommendations.dataset_published',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: id,
      metadata: { wave, label: row.label ?? null, client_wave: row.wave, published_revision, base_revision: row.base_revision ?? null, base_status: guard.base_status, notes: guard.notes, ...lineageOf(row) },
    });
    const out = { id, status: 'published', published_at: now, wave, published_revision, base_status: guard.base_status, notes: guard.notes, ...lineageOf(row) };
    if (!this.engine) return out;
    return { ...out, table_apply: await this.shadowApply({ ...fresh, wave }, userId, guard.base_status) };
  }

  private async shadowApply(row: any, userId: string, baseStatus?: BaseStatus | null): Promise<'ok' | 'applied_with_defaults' | 'failed'> {
    const engine = this.engine!;
    try {
      // The publish flip already bumped the revision; the shadow apply must not bump it a second time.
      const { report } = await engine.runInTx((tx) => engine.applyRow(tx, row, 'publish', 'shadow', { bump: false, baseStatus }));
      this.logger.log(`Shadow apply of wave ${row.wave}: ${JSON.stringify(report.counts)} defaults=${report.defaulted_decisions.length} in ${report.duration_ms}ms`);
      await this.audit.log({
        event_type: 'recommendations.graph_applied',
        user_id: userId,
        resource_type: 'recommendation_dataset',
        resource_id: row.id,
        metadata: { kind: 'publish', mode: 'shadow', counts: report.counts, defaulted: report.defaulted_decisions.length },
      });
      return report.defaulted_decisions.length ? 'applied_with_defaults' : 'ok';
    } catch (err) {
      const code = err instanceof ApplyFailedError ? err.code : (err as any)?.response?.code ?? (err instanceof Error ? err.message : String(err));
      this.logger.warn(`Shadow apply of wave ${row.wave} failed: ${code}`);
      await engine.recordFailure(row.id, 'publish', 'shadow', String(code).slice(0, 300), row.import_report);
      await this.audit.log({
        event_type: 'recommendations.graph_applied',
        user_id: userId,
        resource_type: 'recommendation_dataset',
        resource_id: row.id,
        metadata: { kind: 'publish', mode: 'shadow', error: String(code).slice(0, 300) },
      });
      return 'failed';
    }
  }

  /** Mode `tables`: ONE transaction; any blocking item, stale base, error or timeout rolls the whole publish back. */
  private async publishTables(row: any, userId: string) {
    const engine = this.engine!;
    const id: string = row.id;
    const now = new Date();
    const done = await engine.runInTx(async (tx) => {
      await lockGraph(tx);
      const fresh = await tx.recommendationDataset.findUnique({ where: { id } });
      if (!fresh) throw new NotFoundException('Dataset not found');
      const guard = await this.guardPublish(tx, fresh);
      // The server owns the sequence: the stamped wave is the previous published wave + 1, whatever the client sent.
      const applied = await engine.applyRow(tx, { ...(fresh as any), wave: guard.wave }, 'publish', 'strict', { baseStatus: guard.base_status });
      await tx.recommendationDataset.updateMany({ where: { status: 'published' }, data: { status: 'archived' } });
      await tx.recommendationDataset.update({
        where: { id },
        data: { status: 'published', published_at: now, published_by: userId, wave: guard.wave, published_revision: applied.revision },
      });
      return { applied, guard, label: (fresh as any).label ?? null, client_wave: fresh.wave, base_revision: (fresh as any).base_revision ?? null, lineage: lineageOf(fresh) };
    }).catch((err) => {
      if (err instanceof ApplyFailedError) throw apiError(409, err.code, `The apply failed: ${err.code}`);
      throw err;
    });
    const { applied, guard } = done;
    await this.audit.log({
      event_type: 'recommendations.dataset_published',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: id,
      metadata: {
        wave: guard.wave, label: done.label, client_wave: done.client_wave, published_revision: applied.revision, base_revision: done.base_revision,
        base_status: guard.base_status, notes: guard.notes, apply: { mode: 'strict', counts: applied.report.counts }, ...done.lineage,
      },
    });
    return { id, status: 'published', published_at: now, wave: guard.wave, published_revision: applied.revision, base_status: guard.base_status, notes: guard.notes, ...done.lineage, table_apply: 'ok' as const };
  }

  async deleteDraft(id: string, userId?: string) {
    const row = await this.prisma.recommendationDataset.findUnique({ where: { id }, select: { id: true, status: true, wave: true } });
    if (!row) throw new NotFoundException('Dataset not found');
    if (row.status !== 'draft') throw new BadRequestException('Only drafts can be deleted');
    await this.prisma.recommendationDataset.delete({ where: { id } });
    await this.audit.log({
      event_type: 'recommendations.dataset_deleted',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: id,
      metadata: { wave: row.wave },
    });
    return { message: 'Draft deleted' };
  }

  // ── Suggestions ───────────────────────────────────────────────────────────

  /** At most RATE_LIMIT_MAX per window per hashed IP. Returns false when over the limit. */
  allow(ipHash: string, now = Date.now()): boolean {
    const recent = (this.hits.get(ipHash) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (recent.length >= RATE_LIMIT_MAX) {
      this.hits.set(ipHash, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(ipHash, recent);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) if (v.every((t) => now - t >= RATE_LIMIT_WINDOW_MS)) this.hits.delete(k);
    }
    return true;
  }

  static hashIp(ip: string): string {
    return crypto.createHash('sha256').update(ip).digest('hex');
  }

  /** The first X-Forwarded-For entry, else the socket address. */
  static clientIp(req: any): string {
    const fwd = req?.headers?.['x-forwarded-for'];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
    return first || req?.ip || req?.socket?.remoteAddress || 'unknown';
  }

  /** Throws 429 when over the limit. */
  enforceRateLimit(ipHash: string) {
    if (!this.allow(ipHash)) {
      throw new HttpException('Too many suggestions. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Reviewer/author nodes win over books when a name or id matches. */
  private matchAnchor(nodes: DatasetNode[], recommendedBy: string): DatasetNode | null {
    const q = ci(recommendedBy);
    if (!q) return null;
    const hits = nodes.filter((n) => ci(n.name) === q || ci(n.id) === q);
    return hits.find((n) => n.type !== 'book') ?? hits[0] ?? null;
  }

  async createSuggestion(dto: CreateSuggestionDto, ipHash: string | null) {
    const pub = await this.getPublishedPayload();
    if (!pub) throw new BadRequestException('Suggestions are not open yet');
    const graph = pub.payload as unknown as Dataset;

    const book_title = sanitizePlainText(dto.book_title, 200);
    const author_name = sanitizePlainText(dto.author_name, 150);
    const recommended_by = sanitizePlainText(dto.recommended_by, 150);
    if (!book_title || !author_name || !recommended_by) {
      throw new BadRequestException('Book title, author and recommended-by are all required (plain text only).');
    }
    const url = validateAndNormalizeReferenceUrl(dto.reference_url);
    if (!url.ok) throw new BadRequestException(url.error);

    // 1. Already suggested and not rejected/deferred.
    const dup = await this.prisma.recommendationSuggestion.findFirst({
      where: {
        status: { in: ['pending', 'accepted', 'new'] },
        OR: [
          { normalized_url: url.normalizedUrl },
          {
            book_title: { equals: book_title, mode: 'insensitive' },
            author_name: { equals: author_name, mode: 'insensitive' },
            recommended_by: { equals: recommended_by, mode: 'insensitive' },
          },
        ],
      },
      select: { id: true },
    });
    if (dup) throw new ConflictException('This recommendation pointer has already been suggested.');

    // 2. Already in the published graph.
    const anchor = this.matchAnchor(graph.nodes, recommended_by);
    const inGraphByUrl = graph.edges.some(
      (e) => normalizeUrlForCompare(e.source_url) === url.normalizedUrl || normalizeUrlForCompare(e.archive_url) === url.normalizedUrl,
    );
    const bookIds = new Set(
      graph.nodes.filter((n) => n.type === 'book' && ci(n.name) === ci(book_title) && ci(n.author) === ci(author_name)).map((n) => n.id),
    );
    const inGraphByEdge = !!anchor && graph.edges.some((e) => e.from === anchor.id && bookIds.has(e.to));
    if (inGraphByUrl || inGraphByEdge) throw new ConflictException('This recommendation is already in the published graph.');

    const anchorRef = anchor ? (((anchor as any).uid as string | undefined) ?? (await this.lookupNodeUid(anchor.id))) : null;
    const row = await this.prisma.recommendationSuggestion.create({
      data: {
        node_id: anchor?.id ?? null,
        node_name: anchor?.name ?? null,
        matched_anchor_node_id: anchor?.id ?? null,
        matched_anchor_ref: anchorRef,
        book_title,
        author_name,
        recommended_by,
        reference_url: url.url,
        normalized_url: url.normalizedUrl,
        ip_hash: ipHash,
        status: 'pending',
      },
    });
    void this.notifyStaff({ book_title, author_name, recommended_by, reference_url: url.url, matched: !!anchor });
    return { ok: true as const, id: row.id };
  }

  /** The node uid for a slug (current slug or an alias), or null when the tables do not know it. Never throws. */
  private async lookupNodeUid(slug: string): Promise<string | null> {
    try {
      const map = await this.resolveNodes([slug]);
      return map.get(slug)?.id ?? null;
    } catch {
      return null;
    }
  }

  /** slug (current or alias) -> the live node it resolves to, following merges. Unknown slugs are absent. */
  private async resolveNodes(slugs: string[]): Promise<Map<string, { id: string; slug: string }>> {
    const out = new Map<string, { id: string; slug: string }>();
    const wanted = [...new Set(slugs.filter(Boolean))];
    if (!wanted.length) return out;
    const direct = await this.prisma.recommendationNode.findMany({ where: { slug: { in: wanted } }, select: { id: true, slug: true, merged_into_id: true } });
    const aliases = await this.prisma.recommendationNodeSlugAlias.findMany({ where: { slug: { in: wanted } }, select: { slug: true, node_id: true } });
    const ids = new Set<string>([...aliases.map((a) => a.node_id), ...direct.filter((d) => d.merged_into_id).map((d) => d.merged_into_id!)]);
    const extra = ids.size ? await this.prisma.recommendationNode.findMany({ where: { id: { in: [...ids] } }, select: { id: true, slug: true, merged_into_id: true } }) : [];
    const byId = new Map([...direct, ...extra].map((n) => [n.id, n]));
    const live = (n: { id: string; slug: string; merged_into_id: string | null }) => (n.merged_into_id ? byId.get(n.merged_into_id) ?? n : n);
    for (const d of direct) {
      const l = live(d);
      out.set(d.slug, { id: l.id, slug: l.slug });
    }
    for (const a of aliases) {
      const n = byId.get(a.node_id);
      if (n && !out.has(a.slug)) {
        const l = live(n);
        out.set(a.slug, { id: l.id, slug: l.slug });
      }
    }
    return out;
  }

  /** Rewrites `matched_anchor_node_id` to the node's current slug (a rename or merge keeps old suggestions meaningful). */
  private async withCurrentAnchorSlugs<T extends { matched_anchor_node_id?: string | null }>(rows: T[]): Promise<T[]> {
    try {
      const map = await this.resolveNodes(rows.map((r) => r.matched_anchor_node_id ?? ''));
      if (!map.size) return rows;
      return rows.map((r) => {
        const hit = r.matched_anchor_node_id ? map.get(r.matched_anchor_node_id) : undefined;
        return hit && hit.slug !== r.matched_anchor_node_id ? { ...r, matched_anchor_node_id: hit.slug } : r;
      });
    } catch {
      return rows;
    }
  }

  async listSuggestions(opts: { status?: string; page?: number; limit?: number }) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const page = Math.max(opts.page ?? 1, 1);
    const where = opts.status && ALL_SUGGESTION_STATUSES.includes(opts.status) ? { status: opts.status } : {};
    const [data, total] = await Promise.all([
      this.prisma.recommendationSuggestion.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          ...AGENT_SUGGESTION_SELECT,
          node_id: true,
          node_name: true,
          suggested_url: true,
          note: true,
        },
      }),
      this.prisma.recommendationSuggestion.count({ where }),
    ]);
    return { data: await this.withCurrentAnchorSlugs(data), total, page, limit };
  }

  /** Bot-safe listing: pointer fields and triage state only. */
  async listSuggestionsForAgent(opts: { status: string; since?: string; limit: number; offset: number }) {
    const where: any = { status: opts.status };
    if (opts.since) where.created_at = { gte: new Date(opts.since) };
    const [suggestions, total] = await Promise.all([
      this.prisma.recommendationSuggestion.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: opts.offset,
        take: opts.limit,
        select: AGENT_SUGGESTION_SELECT,
      }),
      this.prisma.recommendationSuggestion.count({ where }),
    ]);
    return { total, offset: opts.offset, limit: opts.limit, suggestions: await this.withCurrentAnchorSlugs(suggestions) };
  }

  /** Triage a suggestion (admin UI and MCP). Returns the bot-safe record. */
  async updateSuggestion(id: string, input: SuggestionTriageInput, userId?: string) {
    const existing = await this.prisma.recommendationSuggestion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Suggestion not found');
    if (!ALL_SUGGESTION_STATUSES.includes(input.status)) throw new BadRequestException('Unknown status');
    const data: Record<string, unknown> = { status: input.status, triaged_at: input.status === 'pending' ? null : new Date() };
    if (input.triage_reason !== undefined) {
      if (HTML_TAG.test(input.triage_reason)) throw new BadRequestException('The reason must be plain text (no HTML).');
      const reason = sanitizePlainText(input.triage_reason, 300);
      data.triage_reason = reason || null;
    }
    if (input.applied_in_wave !== undefined) data.applied_in_wave = input.applied_in_wave;
    if (input.resulting_edge_id !== undefined) {
      if (HTML_TAG.test(input.resulting_edge_id)) throw new BadRequestException('The edge id must be plain text (no HTML).');
      data.resulting_edge_id = sanitizePlainText(input.resulting_edge_id, 100) || null;
    }
    const row = await this.prisma.recommendationSuggestion.update({ where: { id }, data, select: AGENT_SUGGESTION_SELECT });
    await this.audit.log({
      event_type: 'recommendations.suggestion_updated',
      user_id: userId,
      resource_type: 'recommendation_suggestion',
      resource_id: id,
      metadata: { from: existing.status, to: input.status, applied_in_wave: input.applied_in_wave ?? null },
    });
    return (await this.withCurrentAnchorSlugs([row]))[0];
  }

  async exportSuggestionsCsv(): Promise<string> {
    const rows = await this.prisma.recommendationSuggestion.findMany({ orderBy: { created_at: 'desc' }, take: 10000 });
    const head = [
      'id', 'created_at', 'status', 'node_id', 'node_name', 'suggested_url', 'note',
      'book_title', 'author_name', 'recommended_by', 'reference_url', 'matched_anchor_node_id',
      'triage_reason', 'triaged_at', 'applied_in_wave', 'resulting_edge_id',
    ];
    const lines = rows.map((r) =>
      [
        r.id, r.created_at, r.status, r.node_id, r.node_name, r.suggested_url, r.note,
        r.book_title, r.author_name, r.recommended_by, r.reference_url, r.matched_anchor_node_id,
        r.triage_reason, r.triaged_at, r.applied_in_wave, r.resulting_edge_id,
      ]
        .map(csvField)
        .join(','),
    );
    return [head.join(','), ...lines].join('\r\n') + '\r\n';
  }

  /** Best effort: email problems never fail a submission. */
  private async notifyStaff(p: { book_title: string; author_name: string; recommended_by: string; reference_url: string; matched: boolean }): Promise<void> {
    try {
      const cap = await this.prisma.capability.findUnique({ where: { name: 'recommendations.publish' } });
      const roleCaps = cap ? await this.prisma.roleCapability.findMany({ where: { capability_id: cap.id }, select: { role_name: true } }) : [];
      const staff = await this.prisma.user.findMany({
        where: { deleted_at: null, role_name: { in: ['owner', ...roleCaps.map((r) => r.role_name)] } },
        select: { email: true },
      });
      const text = `A visitor pointed at a recommendation.\n\nBook: ${p.book_title}\nAuthor: ${p.author_name}\nRecommended by: ${p.recommended_by}${p.matched ? ' (matches a person in the graph)' : ' (no match in the graph)'}\nLink: ${p.reference_url}\n\nIt is queued as pending for automated review. See Admin → Recommendations → Suggestions. (Visitor text is untrusted; check links before opening them.)`;
      for (const s of staff) {
        await this.email.send({ to: s.email, subject: 'New recommendations suggestion', text }).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(`Suggestion notification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
