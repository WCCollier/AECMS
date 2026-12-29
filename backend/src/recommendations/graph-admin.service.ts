import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditLogService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { Dataset, NodeFieldEditSchema, analyzeReachability } from './dataset.schema';
import { ApplyFailedError, applyDataset } from './identity/apply-dataset';
import { assemblePayload, buildMatchIndex } from './identity/assemble';
import { READING_LIST_KEY, ReadingListMode } from './reading-list/reading-list.constants';
import { Tx, bumpRevision, countReaders, loadState, lockGraph, nextPublishWave, readGraphState } from './identity/db-state';
import { EDITABLE_NODE_FIELDS, ImportPlanSchema, readStoredPlan } from './identity/import-plan';
import type { FieldProvenance } from './identity/types';
import { MergeAdminFieldsError, MergeInvalidError, mergeNodes } from './identity/merge';
import { STRONG_IDENTIFIER_KINDS, normalizeIdentifier } from './identity/normalize';
import { ApplyPlan, changeCount, planApply } from './identity/plan-apply';
import { baseStatusOf } from './recommendations.service';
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

  /** The published row's metadata only: callers that never read the payload must not pay for loading it. */
  private publishedMeta() {
    return this.prisma.recommendationDataset.findFirst({ where: { status: 'published' }, orderBy: { published_at: 'desc' }, select: { id: true, wave: true, label: true, published_at: true } });
  }

  private async dataset(id: string) {
    const row = await this.prisma.recommendationDataset.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Dataset not found');
    return row;
  }

  // ── Flags ──────────────────────────────────────────────────────────────

  async getFlags() {
    return { graph_source: await this.engine.getGraphSource(), reading_list: await this.engine.getReadingListMode() };
  }

  async setFlags(body: { graph_source?: GraphSource; reading_list?: ReadingListMode }, userId: string) {
    if (body.graph_source === undefined && body.reading_list === undefined) return this.getFlags();
    if (body.graph_source === 'tables') {
      const gate = await this.evaluateGate();
      if (!gate.ok) throw apiError(409, 'cutover_gate_failed', `The cutover gate is not satisfied: ${gate.failing.join(', ')}`, { failing: gate.failing, checks: gate.checks });
    }
    if (body.graph_source !== undefined) {
      const from = await this.engine.getGraphSource();
      await this.settings.set({ [GRAPH_SOURCE_KEY]: body.graph_source }, userId);
      await this.audit.log({
        event_type: 'recommendations.flags_changed',
        user_id: userId,
        resource_type: 'recommendation_flags',
        resource_id: GRAPH_SOURCE_KEY,
        metadata: { from, to: body.graph_source },
      });
    }
    if (body.reading_list !== undefined) {
      const from = await this.engine.getReadingListMode();
      await this.settings.set({ [READING_LIST_KEY]: body.reading_list }, userId);
      await this.audit.log({
        event_type: 'recommendations.flags_changed',
        user_id: userId,
        resource_type: 'recommendation_flags',
        resource_id: READING_LIST_KEY,
        metadata: { from, to: body.reading_list },
      });
    }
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
    const base = await this.baseOf(row);
    // A draft previews with the wave a publish would assign; any other row with the wave it was published under.
    const plan = await this.engine.previewPlan(row.payload as unknown as Dataset, row.import_plan, 'strict', row.status === 'draft' ? undefined : row.wave, base?.base_status);
    return {
      dataset_id: id,
      import_plan: readStoredPlan(row.import_plan),
      apply_plan: publicPlan(plan),
      base,
      lineage: this.lineageOf(row),
    };
  }

  /** Restore lineage of a dataset row (null for an ordinary draft). */
  private lineageOf(row: any) {
    return row.restores_dataset_id ? { restores_dataset_id: row.restores_dataset_id, restores_revision: row.restores_revision ?? null } : null;
  }

  /** Where a draft's base stands against the live graph (null for anything that is not a draft). */
  private async baseOf(row: any) {
    if (row.status !== 'draft') return null;
    const st = await readGraphState(this.prisma);
    return { base_revision: row.base_revision ?? null, graph_revision: st.revision, last_publish_revision: st.last_publish_revision, base_status: baseStatusOf(row.base_revision ?? null, st) };
  }

  async resolve(id: string, body: any, userId: string) {
    const row = await this.dataset(id);
    if (row.status === 'archived' || row.status === 'superseded') throw new BadRequestException(`A ${row.status} dataset cannot be resolved`);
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
    const base = await this.baseOf(row);
    const plan = await this.engine.previewPlan(dataset, stored, 'strict', row.status === 'draft' ? undefined : row.wave, base?.base_status);
    return { import_plan: stored, apply_plan: publicPlan(plan), base, lineage: this.lineageOf(row) };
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
    const baseStatus = (await this.baseOf(row))?.base_status;
    let outcome: RehearsalRollback['data'] | null = null;
    try {
      await this.engine.runInTx(async (tx) => {
        await lockGraph(tx);
        const started = Date.now();
        // The wave a real publish would assign. A rehearsal never bumps the stored revision (it rolls back anyway).
        const wave = await nextPublishWave(tx);
        const res = await applyDataset(tx, dataset, { mode: 'strict', importPlan, hooks: this.engine.nodeHooks, wave, baseStatus });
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
      const plan = planApply({ dataset: { ...dataset, wave: d.wave }, importPlan: d.import_plan as any, state, mode: 'strict', keepAdminFields: true });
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

  /**
   * Graph health. Before the cutover (`dataset` mode) the tables must equal the published payload exactly (strict parity).
   * After it (`tables` mode) the tables ARE the truth and published rows are history: an admin merge or identifier edit
   * legitimately makes them differ from the frozen payload, so the payload comparisons are reported (informational)
   * but do not fail `ok`; instead the checks are table integrity, the read model == the tables, and the state of the
   * last publish (applied, no error, no defaulted decisions).
   */
  async verify() {
    const d = await this.published();
    const state = await loadState(this.prisma);
    const gstate = await readGraphState(this.prisma);
    const tablesMode = (await this.engine.getGraphSource()) === 'tables';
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
    // Compare content, not stamps: the payload's own wave/generated_at on both sides.
    const assembled = assemblePayload(state, { schema_version: 1, generated_at: dataset.generated_at, wave: dataset.wave });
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
    const plan = planApply({ dataset: { ...dataset, wave: d.wave }, importPlan: d.import_plan as any, state, mode: 'strict', keepAdminFields: true });
    const nodeSlugs = new Set(state.nodes.map((n) => n.slug));
    const slug_namespace_ok = state.aliases.every((al) => !nodeSlugs.has(al.slug));
    const active_public_id_unique = new Set(activeEdges.map((e) => e.public_id)).size === activeEdges.length;
    const mi = await this.prisma.recommendationPublishedGraph.findUnique({ where: { key: 'match_index' } });
    const match_index_present = !!mi && mi.dataset_id === d.id && mi.etag === buildMatchIndex(state, d.wave).etag;
    // The materialized public graph must be exactly what the tables assemble to right now.
    const gm = await this.prisma.recommendationPublishedGraph.findUnique({ where: { key: 'graph' } });
    const read_model_matches_tables =
      !!gm && gm.dataset_id === d.id && gm.etag === checksumOf(assemblePayload(state, { schema_version: 1, generated_at: dataset.generated_at, wave: d.wave }));
    const report = (d.import_report ?? null) as Partial<ImportReport> | null;
    const deduped = plan.edges.deduped;
    const defaulted = report?.defaulted_decisions?.length ?? 0;
    const last_shadow_apply = { error: report?.error ?? null, dataset_id: d.id, matches_published: !!d.applied_at };
    const second_apply_changes = changeCount(plan.summary);
    const changes_since_publish = Math.max(0, gstate.revision - gstate.last_publish_revision);
    const common =
      counts.nodes_active > 0 && edges_have_active_endpoints && slug_namespace_ok && active_public_id_unique && match_index_present &&
      defaulted === 0 && last_shadow_apply.error === null;
    const parity =
      checksum.equal && slugs_equal && edge_public_ids_equal && reachability_equal && second_apply_changes === 0 && deduped.length === 0 && plan.blocking_items.length === 0;
    const ok = tablesMode ? common && read_model_matches_tables : common && parity;
    return {
      ok, counts, payload_checksum: checksum, slugs_equal, edge_public_ids_equal, edges_have_active_endpoints, reachability_equal,
      second_apply_changes, slug_namespace_ok, active_public_id_unique, match_index_present, deduped_edges: deduped,
      blocking_items: plan.blocking_items.length, defaulted_decisions: defaulted, last_shadow_apply, rehearsal,
      mode: tablesMode ? 'tables_integrity' : 'dataset_parity',
      read_model_matches_tables,
      graph_revision: gstate.revision,
      last_publish_revision: gstate.last_publish_revision,
      changes_since_publish,
      payload_comparison_informational: tablesMode,
    } as VerifyReport;
  }

  /** Live revision, what is published, counts, the graph source and every open draft (so twins are visible). */
  async getStatus() {
    const [gstate, d, source] = await Promise.all([readGraphState(this.prisma), this.publishedMeta(), this.engine.getGraphSource()]);
    const count = (where: Record<string, unknown>) => this.prisma.recommendationNode.count({ where });
    const [active, archived, merged, edgesActive, seeds, drafts, superseded] = await Promise.all([
      count({ status: 'active' }),
      count({ status: 'archived' }),
      count({ status: 'merged' }),
      this.prisma.recommendationEdge.count({ where: { status: 'active' } }),
      count({ status: 'active', is_seed: true }),
      this.prisma.recommendationDataset.findMany({
        where: { status: 'draft' },
        orderBy: { created_at: 'desc' },
        take: 50,
        select: { id: true, label: true, wave: true, created_at: true, base_revision: true, content_hash: true, summary: true, supersedes_id: true, import_plan: true, restores_dataset_id: true, restores_revision: true },
      }),
      this.prisma.recommendationDataset.count({ where: { status: 'superseded' } }),
    ]);
    return {
      graph_revision: gstate.revision,
      last_publish_revision: gstate.last_publish_revision,
      published_dataset_id: d?.id ?? null,
      published_wave: d?.wave ?? null,
      published_label: (d as any)?.label ?? (d ? `wave ${d.wave}` : null),
      published_at: d?.published_at ?? null,
      graph_source: source,
      counts: { nodes_active: active, nodes_archived: archived, nodes_merged: merged, edges_active: edgesActive, seeds },
      drafts: drafts.map((r: any) => ({
        id: r.id,
        label: r.label ?? `wave ${r.wave}`,
        created_at: r.created_at,
        base_revision: r.base_revision ?? null,
        base_status: baseStatusOf(r.base_revision ?? null, gstate),
        content_hash: r.content_hash ?? null,
        summary: r.summary ?? null,
        supersedes_id: r.supersedes_id ?? null,
        plan_confirmed: !!(r.import_plan as any)?.saved_at,
        restores_dataset_id: r.restores_dataset_id ?? null,
        restores_revision: r.restores_revision ?? null,
      })),
      superseded_drafts: superseded,
      twin_warning: drafts.length > 1,
    };
  }

  /**
   * The live graph as a v1 dataset including uid and identifiers: the next snapshot starts from authoritative ids.
   * Additive extras (outside the dataset schema, which strips unknown keys): the live revision to cite as
   * `base_revision`, the published dataset, and the merge / archive tombstones so a consumer can see WHY nodes vanished.
   * `wave` here is advisory only (the server assigns the real one at publish).
   */
  async exportGraph(opts: { redactUserIds?: boolean } = {}) {
    const d = await this.published();
    const state = await loadState(this.prisma);
    const gstate = await readGraphState(this.prisma);
    const generated_at = new Date().toISOString();
    const wave = (d?.wave ?? 0) + 1;
    const payload = assemblePayload(state, { schema_version: 1, generated_at, wave });
    const idents = new Map<string, { kind: string; value: string }[]>();
    for (const i of [...state.identifiers].sort((x, y) => Number(STRONG_IDENTIFIER_KINDS.includes(y.kind)) - Number(STRONG_IDENTIFIER_KINDS.includes(x.kind)))) {
      const l = idents.get(i.node_id) ?? [];
      if (l.length < 20) l.push({ kind: i.kind, value: (i.value_raw ?? i.value_norm).slice(0, 60) });
      idents.set(i.node_id, l);
    }
    const byId = new Map(state.nodes.map((n) => [n.id, n]));
    // Additive: per-field provenance (`field_provenance`, outside the dataset schema, which strips it on re-upload) so the
    // snapshot builder can see which fields an admin edited by hand and keep them.
    const nodes = payload.nodes.map((n: any) => {
      const rawProv = byId.get(n.uid)?.field_provenance as Record<string, FieldProvenance> | undefined;
      // The agent-facing export drops internal user ids (`by`); source, time and revision stay.
      const prov = rawProv && opts.redactUserIds ? Object.fromEntries(Object.entries(rawProv).map(([f, p]) => [f, (({ by: _by, ...rest }) => rest)(p)])) : rawProv;
      return {
        ...n,
        ...(idents.get(n.uid)?.length ? { identifiers: idents.get(n.uid) } : {}),
        ...(prov && Object.keys(prov).length ? { field_provenance: prov } : {}),
      };
    });
    const aliasesOf = new Map<string, string[]>();
    for (const al of state.aliases) aliasesOf.set(al.node_id, [...(aliasesOf.get(al.node_id) ?? []), al.slug]);
    const MERGED_SUFFIX = /~merged-[0-9a-f]{8}$/;
    const merged_nodes = state.nodes
      .filter((n) => n.status === 'merged')
      .map((n) => {
        const into = n.merged_into_id ? byId.get(n.merged_into_id) : undefined;
        const original = n.slug.replace(MERGED_SUFFIX, '');
        return {
          uid: n.id,
          slug: original,
          name: n.name,
          merged_into_id: n.merged_into_id,
          merged_into_slug: into?.slug ?? null,
          merged_at: n.merged_at,
          // the slugs that now resolve to the survivor (the loser's retired slug among them)
          retired_slug_aliases: (aliasesOf.get(n.merged_into_id ?? '') ?? []).filter((a) => a === original || a.startsWith(original.slice(0, 100))),
        };
      });
    const archived_nodes = state.nodes
      .filter((n) => n.status === 'archived')
      .map((n) => ({ uid: n.id, slug: n.slug, name: n.name, type: n.kind, archived_in_wave: n.archived_in_wave, archived_at: n.archived_at }));
    return {
      ...payload,
      nodes,
      graph_revision: gstate.revision,
      last_publish_revision: gstate.last_publish_revision,
      published_dataset_id: d?.id ?? null,
      published_wave: d?.wave ?? null,
      admin_edited_fields: nodes.filter((n: any) => Object.values(n.field_provenance ?? {}).some((p: any) => p?.source === 'admin')).map((n: any) => ({ uid: n.uid, slug: n.id, fields: Object.entries(n.field_provenance).filter(([, p]: any) => p?.source === 'admin').map(([f]) => f) })),
      merged_nodes,
      archived_nodes,
    };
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

  /** Identifier edits take the graph lock and bump the revision in the same transaction, so a publish cannot interleave. */
  async addIdentifier(nodeId: string, body: { kind: string; value: string }, userId: string) {
    await this.getNode(nodeId);
    const norm = normalizeIdentifier(body.kind, body.value);
    if (!norm) throw new BadRequestException('That identifier value is not valid for its kind (for example an ISBN with a bad checksum)');
    await this.engine.warmUp();
    const { row, created, revision } = await this.engine.runInTx(async (tx) => {
      await lockGraph(tx);
      if (STRONG_IDENTIFIER_KINDS.includes(norm.kind)) {
        const other = await tx.recommendationIdentifier.findFirst({
          where: { kind: norm.kind, value_norm: norm.value_norm, node_id: { not: nodeId }, node: { status: 'active' } },
          include: { node: { select: { id: true, slug: true, name: true } } },
        });
        if (other) throw apiError(409, 'identifier_conflict', 'That identifier already belongs to another active node. Merge the nodes or reject the identifier.', { owner: (other as any).node });
      }
      const existing = await tx.recommendationIdentifier.findFirst({ where: { node_id: nodeId, kind: norm.kind, value_norm: norm.value_norm } });
      if (existing) return { row: existing, created: false, revision: null as number | null };
      const made = await tx.recommendationIdentifier.create({
        data: { node_id: nodeId, kind: norm.kind, value_norm: norm.value_norm, value_raw: norm.value_raw, source: 'manual', created_by: userId },
      });
      return { row: made, created: true, revision: await bumpRevision(tx) };
    });
    if (created) {
      await this.audit.log({
        event_type: 'recommendations.identifier_added',
        user_id: userId,
        resource_type: 'recommendation_node',
        resource_id: nodeId,
        metadata: { kind: norm.kind, value_norm: norm.value_norm, identifier_id: row.id, graph_revision: revision },
      });
      await this.refreshReadModels();
    }
    return row;
  }

  async removeIdentifier(nodeId: string, identifierId: string, userId?: string) {
    await this.engine.warmUp();
    const { row, revision } = await this.engine.runInTx(async (tx) => {
      await lockGraph(tx);
      const found = await tx.recommendationIdentifier.findFirst({ where: { id: identifierId, node_id: nodeId } });
      if (!found) throw new NotFoundException('Identifier not found');
      await tx.recommendationIdentifier.delete({ where: { id: identifierId } });
      return { row: found, revision: await bumpRevision(tx) };
    });
    await this.audit.log({
      event_type: 'recommendations.identifier_removed',
      user_id: userId,
      resource_type: 'recommendation_node',
      resource_id: nodeId,
      metadata: { kind: row.kind, value_norm: row.value_norm, identifier_id: identifierId, graph_revision: revision },
    });
    await this.refreshReadModels();
  }

  /**
   * The node field editor: admin-only edits of curated content (EDITABLE_NODE_FIELDS), never identity, slug, status or
   * merge state. Runs in ONE transaction under the graph lock: optimistic-concurrency check (`expected_version` must equal
   * the node's current `edit_version`, else 409 edit_conflict), field write + per-field provenance (`source: admin`, who,
   * when, the new graph revision), revision bump and read-model refresh, so a publish cannot interleave and the public
   * graph reflects the edit. A later dataset that disagrees with an admin-edited field surfaces as a `field_conflict`
   * in its review plan instead of silently overwriting it.
   * Only available when the graph source is `tables` (the tables are the live truth): in legacy `dataset` mode the
   * public graph is the published payload, so an edit would be invisible and would make verify's parity check fail.
   */
  async editNodeFields(nodeId: string, body: { expected_version?: unknown; fields?: unknown }, userId: string) {
    if (!Number.isInteger(body?.expected_version) || (body.expected_version as number) < 0) {
      throw apiError(400, 'expected_version_required', 'expected_version (the node\'s edit_version you loaded) is required, so two editors cannot silently overwrite each other.');
    }
    const parsed = NodeFieldEditSchema.safeParse(body.fields ?? {});
    if (!parsed.success) {
      throw new BadRequestException({ message: 'Invalid fields', errors: parsed.error.issues.slice(0, 20).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) });
    }
    const edit = parsed.data as Record<string, unknown>;
    if (!Object.keys(edit).length) throw new BadRequestException('Nothing to edit: send at least one field');
    if ((await this.engine.getGraphSource()) !== 'tables') {
      throw apiError(409, 'edit_requires_tables_mode', 'Nodes can only be edited when the graph source is "tables". In dataset mode the public graph is the published file, so an edit would not show and would break verification.');
    }
    await this.engine.warmUp();
    const expected = body.expected_version as number;
    const result = await this.engine.runInTx(async (tx) => {
      await lockGraph(tx);
      const node = await tx.recommendationNode.findUnique({ where: { id: nodeId } });
      if (!node) throw new NotFoundException('Node not found');
      if (node.status !== 'active') throw apiError(409, 'node_not_editable', `Only an active node can be edited (this one is ${node.status}).`);
      const current = node.edit_version ?? 0;
      if (current !== expected) {
        throw apiError(409, 'edit_conflict', 'This node changed since you loaded it. Reload and re-apply your edit.', { current_version: current, expected_version: expected });
      }
      const meta: Record<string, unknown> = { ...((node.metadata ?? {}) as Record<string, unknown>) };
      const data: Record<string, unknown> = {};
      const changed: { field: string; from: unknown; to: unknown }[] = [];
      for (const [f, v] of Object.entries(edit)) {
        if (!(EDITABLE_NODE_FIELDS as readonly string[]).includes(f)) continue; // the schema is strict; belt and braces
        const isMeta = f === 'tone' || f === 'cautions';
        const from = isMeta ? (meta[f] ?? null) : ((node as any)[f] ?? null);
        const to = v === undefined ? null : v;
        if (JSON.stringify(from) === JSON.stringify(to)) continue;
        changed.push({ field: f, from, to });
        if (isMeta) {
          if (to === null) delete meta[f];
          else meta[f] = to;
        } else data[f] = to;
      }
      if (!changed.length) return { changed, revision: null as number | null, node };
      const revision = await bumpRevision(tx);
      const at = new Date().toISOString();
      const prov: Record<string, FieldProvenance> = { ...((node.field_provenance ?? {}) as unknown as Record<string, FieldProvenance>) };
      for (const c of changed) prov[c.field] = { source: 'admin', by: userId, at, revision };
      if (changed.some((c) => c.field === 'tone' || c.field === 'cautions')) data.metadata = meta;
      const updated = await tx.recommendationNode.update({
        where: { id: nodeId },
        data: { ...data, field_provenance: prov as any, edit_version: { increment: 1 } } as any,
      });
      await this.refreshReadModels(tx);
      return { changed, revision, node: updated };
    });
    if (result.changed.length) {
      await this.audit.log({
        event_type: 'recommendations.node_edited',
        user_id: userId,
        resource_type: 'recommendation_node',
        resource_id: nodeId,
        metadata: { fields: result.changed.map((c) => ({ field: c.field, from: truncateValue(c.from), to: truncateValue(c.to) })), graph_revision: result.revision },
      });
    }
    return { changed: result.changed.map((c) => c.field), graph_revision: result.revision, node: await this.getNode(nodeId) };
  }

  async merge(survivorId: string, body: { loser_id: string; acknowledge?: boolean; acknowledge_admin_fields?: boolean }, userId: string) {
    if (body.acknowledge !== true) throw apiError(400, 'acknowledge_required', 'Merging cannot be undone in this version. Set acknowledge: true to confirm.');
    await this.getNode(survivorId);
    await this.getNode(body.loser_id);
    await this.engine.warmUp();
    let result;
    let revision: number | null = null;
    try {
      result = await this.engine.runInTx(async (tx) => {
        await lockGraph(tx);
        const r = await mergeNodes(tx, survivorId, body.loser_id, this.engine.nodeHooks, undefined, { acknowledgeDroppedAdminFields: body.acknowledge_admin_fields === true });
        revision = await bumpRevision(tx);
        await this.refreshReadModels(tx);
        return r;
      });
    } catch (err) {
      if (err instanceof MergeAdminFieldsError) {
        throw apiError(409, 'merge_admin_fields_conflict', `${err.message} Set acknowledge_admin_fields: true to merge anyway.`, { dropped: err.dropped });
      }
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
        admin_fields_transferred: result.admin_fields_transferred,
        admin_fields_dropped: result.admin_fields_dropped.map((d) => ({ field: d.field, loser_value: truncateValue(d.loser_value), survivor_value: truncateValue(d.survivor_value) })),
        graph_revision: revision,
      },
    });
    return result;
  }
}

const truncateValue = (v: unknown) => (typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}…` : v);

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
  mode?: 'dataset_parity' | 'tables_integrity';
  read_model_matches_tables?: boolean;
  graph_revision?: number;
  last_publish_revision?: number;
  changes_since_publish?: number;
  payload_comparison_informational?: boolean;
}
