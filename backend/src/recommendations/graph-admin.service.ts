import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditLogService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { Dataset, analyzeReachability } from './dataset.schema';
import { ApplyFailedError, applyDataset } from './identity/apply-dataset';
import { assemblePayload, buildMatchIndex } from './identity/assemble';
import { Tx, countReaders, loadState, lockGraph } from './identity/db-state';
import { ImportPlanSchema, readStoredPlan } from './identity/import-plan';
import { MergeInvalidError, mergeNodes } from './identity/merge';
import { STRONG_IDENTIFIER_KINDS, normalizeIdentifier } from './identity/normalize';
import { ApplyPlan, changeCount, planApply } from './identity/plan-apply';
import { checksumOf, toPublicPayload, withoutUid } from './identity/public-payload';
import { GRAPH_SOURCE_KEY, GraphEngine, GraphSource, ImportReport, apiError, buildReport, publicPlan, toCounts } from './graph-engine.service';

const MAX_ID = 120;

class RehearsalRollback extends Error {
  constructor(public readonly data: { summary: ApplyPlan['summary']; equal: boolean; duration_ms: number }) {
    super('rehearsal rollback');
  }
}

export interface RehearsalRow {
  id: string;
  wave: number;
  published_at: Date | null;
  applied_at: Date | null;
  import_plan: unknown;
  import_report: unknown;
}

const sumCounts = (c: unknown) => Object.values((c ?? {}) as Record<string, unknown>).reduce<number>((a, v) => a + (typeof v === 'number' ? v : 0), 0);

/**
 * The rehearsal record is DERIVED from dataset rows (PRD 17, 8.10), never set by hand.
 * Every backfill apply starts a new epoch: only runs later than the latest backfill count.
 */
export function deriveRehearsal(rows: RehearsalRow[]): { recorded: boolean; kind: string | null; dataset_id: string | null; wave: number | null; at: string | null } {
  const none = { recorded: false, kind: null, dataset_id: null, wave: null, at: null };
  const backfills = rows
    .map((r) => Date.parse(((r.import_report ?? {}) as Partial<ImportReport>).last_backfill_at ?? ''))
    .filter((t) => Number.isFinite(t));
  if (!backfills.length) return none;
  const tBackfill = Math.max(...backfills);
  let best: { t: number; row: RehearsalRow; kind: string } | null = null;
  for (const r of rows) {
    const plan = (r.import_plan ?? {}) as { saved_at?: string | null };
    const rep = (r.import_report ?? null) as Partial<ImportReport> | null;
    if (!plan.saved_at || !rep) continue;
    if (rep.error || (rep.defaulted_decisions?.length ?? 0) > 0 || sumCounts(rep.counts) < 1) continue;
    let t: number | null = null;
    if (rep.kind === 'rehearsal' && rep.roundtrip_equal === true && rep.rehearsed_at) {
      const at = Date.parse(rep.rehearsed_at);
      if (at > tBackfill) t = at;
    } else if ((rep.kind === 'publish' || rep.kind === 'reapply') && r.published_at && r.applied_at) {
      const at = r.applied_at.getTime();
      if (at > tBackfill) t = at;
    }
    if (t !== null && (!best || t > best.t)) best = { t, row: r, kind: rep.kind! };
  }
  return best ? { recorded: true, kind: best.kind, dataset_id: best.row.id, wave: best.row.wave, at: new Date(best.t).toISOString() } : none;
}

@Injectable()
export class GraphAdminService {
  private readonly logger = new Logger(GraphAdminService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditLogService,
    private settings: SettingsService,
    private engine: GraphEngine,
  ) {}

  private published() {
    return this.prisma.recommendationDataset.findFirst({ where: { status: 'published' }, orderBy: { published_at: 'desc' } });
  }

  private async dataset(id: string) {
    const row = await this.prisma.recommendationDataset.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Dataset not found');
    return row;
  }

  // ── Flags ──────────────────────────────────────────────────────────────

  async getFlags() {
    return { graph_source: await this.engine.getGraphSource() };
  }

  async setFlags(body: { graph_source?: GraphSource }, userId: string) {
    if (body.graph_source === undefined) return this.getFlags();
    if (body.graph_source === 'tables') {
      const gate = await this.evaluateGate();
      if (!gate.ok) throw apiError(409, 'cutover_gate_failed', `The cutover gate is not satisfied: ${gate.failing.join(', ')}`, { failing: gate.failing, checks: gate.checks });
    }
    const from = await this.engine.getGraphSource();
    await this.settings.set({ [GRAPH_SOURCE_KEY]: body.graph_source }, userId);
    await this.audit.log({
      event_type: 'recommendations.flags_changed',
      user_id: userId,
      resource_type: 'recommendation_flags',
      resource_id: GRAPH_SOURCE_KEY,
      metadata: { from, to: body.graph_source },
    });
    return this.getFlags();
  }

  /** Evaluated inline on every flip to `tables`; no stored "latest verify" is trusted. */
  async evaluateGate() {
    const v = await this.verify();
    const checks = {
      verify: v.ok,
      blocking_items: v.blocking_items === 0,
      defaulted_decisions: v.defaulted_decisions === 0,
      rehearsal: v.rehearsal.recorded,
    };
    const failing = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    return { ok: failing.length === 0, checks, failing };
  }

  // ── Plan, resolve, reapply ─────────────────────────────────────────────

  async plan(id: string) {
    const row = await this.dataset(id);
    const plan = await this.engine.previewPlan(row.payload as unknown as Dataset, row.import_plan);
    return { dataset_id: id, import_plan: readStoredPlan(row.import_plan), apply_plan: publicPlan(plan) };
  }

  async resolve(id: string, body: any, userId: string) {
    const row = await this.dataset(id);
    if (row.status === 'archived') throw new BadRequestException('An archived dataset cannot be resolved');
    // saved_at / saved_by are server-set; anything the client sends for them is ignored.
    const { saved_at: _a, saved_by: _b, ...input } = (body?.import_plan ?? {}) as Record<string, unknown>;
    const parsed = ImportPlanSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestException({ message: 'Invalid import_plan', errors: parsed.error.issues.slice(0, 20).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) });
    }
    const dataset = row.payload as unknown as Dataset;
    const slugs = new Set(dataset.nodes.map((n) => n.id));
    const errors: string[] = [];
    const uids = new Set<string>();
    for (const [slug, d] of Object.entries(parsed.data.nodes)) {
      if (!slugs.has(slug)) errors.push(`nodes.${slug}: not a node in this dataset`);
      if (d.uid) uids.add(d.uid);
      if (d.merge_into) uids.add(d.merge_into);
    }
    if (uids.size) {
      const found = await this.prisma.recommendationNode.findMany({ where: { id: { in: [...uids] } }, select: { id: true } });
      const have = new Set(found.map((f) => f.id));
      for (const u of uids) if (!have.has(u)) errors.push(`uid ${u} does not exist`);
    }
    if (errors.length) throw new BadRequestException({ message: 'Invalid import_plan', errors });
    const stored = { ...parsed.data, saved_at: new Date().toISOString(), saved_by: userId };
    await this.prisma.recommendationDataset.update({ where: { id }, data: { import_plan: stored as any } });
    const plan = await this.engine.previewPlan(dataset, stored);
    return { import_plan: stored, apply_plan: publicPlan(plan) };
  }

  async reapply(id: string, userId: string) {
    const row = await this.dataset(id);
    if (row.status !== 'published') throw new BadRequestException('Only the published dataset can be re-applied');
    const tables = (await this.engine.getGraphSource()) === 'tables';
    await this.engine.warmUp();
    try {
      const { report } = await this.engine.runInTx((tx) => this.engine.applyRow(tx, row as any, 'reapply', tables ? 'strict' : 'shadow'));
      await this.audit.log({
        event_type: 'recommendations.graph_applied',
        user_id: userId,
        resource_type: 'recommendation_dataset',
        resource_id: id,
        metadata: { kind: 'reapply', mode: tables ? 'strict' : 'shadow', counts: report.counts, defaulted: report.defaulted_decisions.length },
      });
      return { table_apply: report.defaulted_decisions.length ? ('applied_with_defaults' as const) : ('ok' as const), import_report: report };
    } catch (err) {
      if (tables) throw err instanceof ApplyFailedError ? apiError(409, err.code, `The apply failed: ${err.code}`) : err;
      const code = err instanceof ApplyFailedError ? err.code : (err as any)?.response?.code ?? (err instanceof Error ? err.message : String(err));
      const report = await this.engine.recordFailure(id, 'reapply', 'shadow', String(code).slice(0, 300), row.import_report);
      return { table_apply: 'failed' as const, import_report: report };
    }
  }

  // ── Rehearsal ──────────────────────────────────────────────────────────

  async rehearse(id: string, userId: string) {
    const row = await this.dataset(id);
    if (row.status !== 'draft') throw apiError(409, 'rehearse_invalid', 'Only a draft can be rehearsed');
    const importPlan = readStoredPlan(row.import_plan);
    if (!importPlan.saved_at) throw apiError(409, 'plan_not_confirmed', 'Save the decisions (or confirm the plan) before rehearsing');
    const dataset = row.payload as unknown as Dataset;
    await this.engine.warmUp();
    let outcome: RehearsalRollback['data'] | null = null;
    try {
      await this.engine.runInTx(async (tx) => {
        await lockGraph(tx);
        const started = Date.now();
        const res = await applyDataset(tx, dataset, { mode: 'strict', importPlan, hooks: this.engine.nodeHooks });
        const state = await loadState(tx);
        const assembled = assemblePayload(state, { schema_version: 1, generated_at: dataset.generated_at, wave: dataset.wave });
        const equal =
          checksumOf(withoutUid(toPublicPayload(assembled, 'tables'))) === checksumOf(withoutUid(toPublicPayload(dataset, 'dataset')));
        throw new RehearsalRollback({ summary: res.summary, equal, duration_ms: Date.now() - started });
      });
    } catch (err) {
      if (err instanceof RehearsalRollback) outcome = err.data;
      else if (err instanceof ApplyFailedError) throw apiError(409, err.code, `The apply failed: ${err.code}`);
      else throw err;
    }
    if (!outcome) throw new Error('Rehearsal did not complete');
    const rehearsed_at = new Date().toISOString();
    const report = buildReport('rehearsal', 'dry_run', null, {
      counts: toCounts(outcome.summary),
      details: { renamed: outcome.summary.renamed, reactivated: outcome.summary.reactivated },
      roundtrip_equal: outcome.equal,
      rehearsed_at,
      duration_ms: outcome.duration_ms,
    });
    // Outside the (rolled back) transaction: the only write a rehearsal makes is this report on the draft row.
    await this.prisma.recommendationDataset.update({ where: { id }, data: { import_report: report as any } });
    await this.audit.log({
      event_type: 'recommendations.graph_rehearsed',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: id,
      metadata: { wave: row.wave, counts: report.counts, roundtrip_equal: outcome.equal },
    });
    return { rehearsal: { dataset_id: id, wave: row.wave, counts: report.counts, roundtrip_equal: outcome.equal, rehearsed_at }, import_report: report };
  }

  // ── Backfill, verify, export ───────────────────────────────────────────

  private overLimit(d: Dataset): string[] {
    const out = new Set<string>();
    for (const n of d.nodes) if (n.id.length > MAX_ID) out.add(n.id);
    for (const e of d.edges) {
      if (e.from.length > MAX_ID) out.add(e.from);
      if (e.to.length > MAX_ID) out.add(e.to);
      if (e.date_found.length > MAX_ID) out.add(`date_found:${e.id}`);
    }
    return [...out];
  }

  async backfill(apply: boolean, userId: string) {
    const d = await this.published();
    if (!d) throw new BadRequestException('There is no published dataset to backfill from');
    const dataset = d.payload as unknown as Dataset;
    const over = this.overLimit(dataset);
    if (!apply) {
      const state = await loadState(this.prisma);
      const plan = planApply({ dataset, importPlan: d.import_plan as any, state, mode: 'strict' });
      return {
        dry_run: true,
        dataset_id: d.id,
        wave: d.wave,
        nodes: dataset.nodes.length,
        edges: dataset.edges.length,
        over_120_ids: over,
        deduped_edges: plan.edges.deduped,
        blocking_items: plan.blocking_items,
        warnings: plan.warnings,
        summary: plan.summary,
      };
    }
    if (over.length) {
      throw apiError(409, 'plan_blocked', `${over.length} identifiers are longer than ${MAX_ID} characters`, {
        plan: { blocking: true, blocking_items: [{ code: 'id_too_long', ids: over }], warnings: [], summary: null },
      });
    }
    await this.engine.warmUp();
    const { report } = await this.engine.runInTx((tx) => this.engine.applyRow(tx, d as any, 'backfill', 'strict'));
    await this.audit.log({
      event_type: 'recommendations.graph_backfilled',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: d.id,
      metadata: { wave: d.wave, counts: report.counts },
    });
    return { dry_run: false, dataset_id: d.id, wave: d.wave, import_report: report };
  }

  async verify() {
    const d = await this.published();
    const state = await loadState(this.prisma);
    const active = state.nodes.filter((n) => n.status === 'active');
    const counts = {
      nodes_active: active.length,
      nodes_archived: state.nodes.filter((n) => n.status === 'archived').length,
      nodes_merged: state.nodes.filter((n) => n.status === 'merged').length,
      edges_active: state.edges.filter((e) => e.status === 'active').length,
      seeds: active.filter((n) => n.is_seed).length,
      shortlist_items: state.items.length,
    };
    const allRows = await this.prisma.recommendationDataset.findMany({
      select: { id: true, wave: true, published_at: true, applied_at: true, import_plan: true, import_report: true },
    });
    const rehearsal = deriveRehearsal(allRows.filter((r) => r.import_report) as RehearsalRow[]);
    if (!d) {
      return {
        ok: false, error: 'no_published_dataset', counts, blocking_items: 0, defaulted_decisions: 0, rehearsal,
      } as VerifyReport;
    }
    const dataset = d.payload as unknown as Dataset;
    const assembled = assemblePayload(state, { schema_version: 1, generated_at: dataset.generated_at, wave: d.wave });
    const assembledPublic = withoutUid(toPublicPayload(assembled, 'tables')) as unknown as Dataset;
    const storedPublic = withoutUid(toPublicPayload(dataset, 'dataset')) as Dataset;
    const checksum = { assembled: checksumOf(assembledPublic), stored: checksumOf(storedPublic), equal: false };
    checksum.equal = checksum.assembled === checksum.stored;
    const sameSet = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === new Set(b).size && a.every((x) => new Set(b).has(x));
    const slugs_equal = sameSet(assembledPublic.nodes.map((n) => n.id), storedPublic.nodes.map((n) => n.id));
    const edge_public_ids_equal = sameSet(assembledPublic.edges.map((e) => e.id), storedPublic.edges.map((e) => e.id));
    const isActive = new Set(active.map((n) => n.id));
    const activeEdges = state.edges.filter((e) => e.status === 'active');
    const edges_have_active_endpoints = activeEdges.every((e) => isActive.has(e.source_node_id) && isActive.has(e.target_node_id));
    const a = analyzeReachability(assembledPublic, null);
    const b = analyzeReachability(storedPublic, null);
    const reachability_equal = sameSet(a.unreachable_node_ids, b.unreachable_node_ids) && sameSet(assembledPublic.seeds, storedPublic.seeds);
    const plan = planApply({ dataset, importPlan: d.import_plan as any, state, mode: 'strict' });
    const nodeSlugs = new Set(state.nodes.map((n) => n.slug));
    const slug_namespace_ok = state.aliases.every((al) => !nodeSlugs.has(al.slug));
    const active_public_id_unique = new Set(activeEdges.map((e) => e.public_id)).size === activeEdges.length;
    const mi = await this.prisma.recommendationPublishedGraph.findUnique({ where: { key: 'match_index' } });
    const match_index_present = !!mi && mi.dataset_id === d.id && mi.etag === buildMatchIndex(state, d.wave).etag;
    const report = (d.import_report ?? null) as Partial<ImportReport> | null;
    const deduped = plan.edges.deduped;
    const defaulted = report?.defaulted_decisions?.length ?? 0;
    const last_shadow_apply = { error: report?.error ?? null, dataset_id: d.id, matches_published: !!d.applied_at };
    const second_apply_changes = changeCount(plan.summary);
    const ok =
      counts.nodes_active > 0 &&
      checksum.equal && slugs_equal && edge_public_ids_equal && edges_have_active_endpoints && reachability_equal &&
      second_apply_changes === 0 && slug_namespace_ok && active_public_id_unique && match_index_present &&
      deduped.length === 0 && defaulted === 0 && plan.blocking_items.length === 0 && last_shadow_apply.error === null;
    return {
      ok, counts, payload_checksum: checksum, slugs_equal, edge_public_ids_equal, edges_have_active_endpoints, reachability_equal,
      second_apply_changes, slug_namespace_ok, active_public_id_unique, match_index_present, deduped_edges: deduped,
      blocking_items: plan.blocking_items.length, defaulted_decisions: defaulted, last_shadow_apply, rehearsal,
    } as VerifyReport;
  }

  /** The live graph as a v1 dataset including uid and identifiers: the next wave starts from authoritative ids. */
  async exportGraph() {
    const d = await this.published();
    const state = await loadState(this.prisma);
    const generated_at = new Date().toISOString();
    const wave = (d?.wave ?? 0) + 1;
    const payload = assemblePayload(state, { schema_version: 1, generated_at, wave });
    const idents = new Map<string, { kind: string; value: string }[]>();
    for (const i of [...state.identifiers].sort((x, y) => Number(STRONG_IDENTIFIER_KINDS.includes(y.kind)) - Number(STRONG_IDENTIFIER_KINDS.includes(x.kind)))) {
      const l = idents.get(i.node_id) ?? [];
      if (l.length < 20) l.push({ kind: i.kind, value: (i.value_raw ?? i.value_norm).slice(0, 60) });
      idents.set(i.node_id, l);
    }
    const nodes = payload.nodes.map((n: any) => (idents.get(n.uid)?.length ? { ...n, identifiers: idents.get(n.uid) } : n));
    return { ...payload, nodes };
  }

  // ── Nodes and identifiers ──────────────────────────────────────────────

  async listNodes(q: { status?: string; kind?: string; q?: string; page?: number; page_size?: number }) {
    const pageSize = Math.min(Math.max(q.page_size ?? 50, 1), 100);
    const page = Math.max(q.page ?? 1, 1);
    const where: any = {};
    if (q.status && ['active', 'archived', 'merged'].includes(q.status)) where.status = q.status;
    if (q.kind && ['reviewer', 'author', 'book'].includes(q.kind)) where.kind = q.kind;
    if (q.q?.trim()) where.OR = [{ name: { contains: q.q.trim(), mode: 'insensitive' } }, { slug: { contains: q.q.trim(), mode: 'insensitive' } }];
    const [rows, total] = await Promise.all([
      this.prisma.recommendationNode.findMany({
        where, orderBy: [{ status: 'asc' }, { name: 'asc' }], skip: (page - 1) * pageSize, take: pageSize,
        select: { id: true, slug: true, kind: true, name: true, author_name: true, status: true, merged_into_id: true, first_wave: true, last_wave: true, archived_in_wave: true },
      }),
      this.prisma.recommendationNode.count({ where }),
    ]);
    const readers = await countReaders(this.engine.nodeHooks, rows.map((r) => r.id));
    return { data: rows.map((r) => ({ ...r, reader_count: readers.get(r.id) ?? 0 })), total, page, page_size: pageSize };
  }

  async getNode(id: string) {
    const node = await this.prisma.recommendationNode.findUnique({
      where: { id },
      include: { identifiers: { orderBy: { kind: 'asc' } }, slug_aliases: true, merged_from: { select: { id: true, slug: true, name: true } } },
    });
    if (!node) throw new NotFoundException('Node not found');
    const readers = await countReaders(this.engine.nodeHooks, [id]);
    return { ...node, reader_count: readers.get(id) ?? 0 };
  }

  async listIdentifiers(nodeId: string) {
    await this.getNode(nodeId);
    return this.prisma.recommendationIdentifier.findMany({ where: { node_id: nodeId }, orderBy: [{ kind: 'asc' }, { value_norm: 'asc' }] });
  }

  private async refreshReadModels(tx?: Tx) {
    const d = await this.published();
    if (!d) return;
    try {
      await this.engine.rebuildReadModels(d.id, d.wave, (d.payload as any).generated_at, tx);
    } catch (err) {
      if (tx) throw err;
      this.logger.warn(`Read model refresh failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async addIdentifier(nodeId: string, body: { kind: string; value: string }, userId: string) {
    await this.getNode(nodeId);
    const norm = normalizeIdentifier(body.kind, body.value);
    if (!norm) throw new BadRequestException('That identifier value is not valid for its kind (for example an ISBN with a bad checksum)');
    if (STRONG_IDENTIFIER_KINDS.includes(norm.kind)) {
      const other = await this.prisma.recommendationIdentifier.findFirst({
        where: { kind: norm.kind, value_norm: norm.value_norm, node_id: { not: nodeId }, node: { status: 'active' } },
        include: { node: { select: { id: true, slug: true, name: true } } },
      });
      if (other) throw apiError(409, 'identifier_conflict', 'That identifier already belongs to another active node. Merge the nodes or reject the identifier.', { owner: other.node });
    }
    const existing = await this.prisma.recommendationIdentifier.findFirst({ where: { node_id: nodeId, kind: norm.kind, value_norm: norm.value_norm } });
    const row =
      existing ??
      (await this.prisma.recommendationIdentifier.create({
        data: { node_id: nodeId, kind: norm.kind, value_norm: norm.value_norm, value_raw: norm.value_raw, source: 'manual', created_by: userId },
      }));
    await this.refreshReadModels();
    return row;
  }

  async removeIdentifier(nodeId: string, identifierId: string) {
    const row = await this.prisma.recommendationIdentifier.findFirst({ where: { id: identifierId, node_id: nodeId } });
    if (!row) throw new NotFoundException('Identifier not found');
    await this.prisma.recommendationIdentifier.delete({ where: { id: identifierId } });
    await this.refreshReadModels();
  }

  async merge(survivorId: string, body: { loser_id: string; acknowledge?: boolean }, userId: string) {
    if (body.acknowledge !== true) throw apiError(400, 'acknowledge_required', 'Merging cannot be undone in this version. Set acknowledge: true to confirm.');
    await this.getNode(survivorId);
    await this.getNode(body.loser_id);
    await this.engine.warmUp();
    let result;
    try {
      result = await this.engine.runInTx(async (tx) => {
        const r = await mergeNodes(tx, survivorId, body.loser_id, this.engine.nodeHooks);
        await this.refreshReadModels(tx);
        return r;
      });
    } catch (err) {
      if (err instanceof MergeInvalidError) throw apiError(409, 'merge_invalid', err.message);
      throw err;
    }
    await this.audit.log({
      event_type: 'recommendations.node_merged',
      user_id: userId,
      resource_type: 'recommendation_node',
      resource_id: survivorId,
      metadata: {
        loser_id: result.loser_id,
        loser_slug: result.loser_slug,
        repointed_edge_ids: result.repointed_edge_ids,
        retired_edge_ids: result.retired_edge_ids,
        flattened_child_ids: result.flattened_child_ids,
      },
    });
    return result;
  }
}

export interface VerifyReport {
  ok: boolean;
  error?: string;
  counts: Record<string, number>;
  payload_checksum?: { assembled: string; stored: string; equal: boolean };
  slugs_equal?: boolean;
  edge_public_ids_equal?: boolean;
  edges_have_active_endpoints?: boolean;
  reachability_equal?: boolean;
  second_apply_changes?: number;
  slug_namespace_ok?: boolean;
  active_public_id_unique?: boolean;
  match_index_present?: boolean;
  deduped_edges?: unknown[];
  blocking_items: number;
  defaulted_decisions: number;
  last_shadow_apply?: { error: string | null; dataset_id: string; matches_published: boolean };
  rehearsal: ReturnType<typeof deriveRehearsal>;
}
