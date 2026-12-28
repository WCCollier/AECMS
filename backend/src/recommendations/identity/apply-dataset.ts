import { Dataset } from '../dataset.schema';
import { ApplyMode, ApplyPlan, BaseStatusLike, PlanSummary, changeCount, planApply, planEdges } from './plan-apply';
import { StoredImportPlan } from './import-plan';
import { MergeResult, mergeNodes } from './merge';
import { Tx, countReaders, loadState, lockGraph } from './db-state';
import { NodeRow, RecommendationNodeHook } from './types';

export class PlanBlockedError extends Error {
  constructor(public readonly plan: ApplyPlan) {
    super(`${plan.blocking_items.length} blocking items need a decision`);
  }
}
export class ApplyFailedError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

export interface ApplyOptions {
  mode: ApplyMode;
  importPlan: StoredImportPlan | null;
  hooks?: RecommendationNodeHook[];
  /** The wave to stamp (first_wave, archived_in_wave, slug suffixes ...). Defaults to the dataset's own `wave`. */
  wave?: number;
  /** The draft's base status; a stale or unknown base lowers the mass-archive threshold (and makes a large archive need a counted ack). */
  baseStatus?: BaseStatusLike | null;
  /** Re-running a published dataset (reapply / backfill): admin-edited fields are kept, never overwritten. */
  keepAdminFields?: boolean;
}

export interface ApplyResult {
  plan: ApplyPlan;
  summary: PlanSummary;
  merges: MergeResult[];
  duration_ms: number;
}

const CHUNK = 500;
const chunks = <T>(list: T[], n = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
};

/**
 * Executes planApply() against the tables inside the caller's transaction (PRD 17, 8.5/8.6). It takes the
 * advisory lock, writes only what changed, and never deletes graph rows (archive, retire, alias instead).
 * `strict` throws PlanBlockedError with nothing written; `shadow` takes recorded defaults.
 */
export async function applyDataset(tx: Tx, input: Dataset, opts: ApplyOptions): Promise<ApplyResult> {
  const started = Date.now();
  const dataset: Dataset = opts.wave !== undefined && opts.wave !== input.wave ? { ...input, wave: opts.wave } : input;
  const hooks = opts.hooks ?? [];
  await lockGraph(tx);
  const state = await loadState(tx);
  const readers = await countReaders(hooks, state.nodes.map((n) => n.id));
  const plan = planApply({ dataset, importPlan: opts.importPlan, state, mode: opts.mode, readers, baseStatus: opts.baseStatus, keepAdminFields: opts.keepAdminFields });
  if (plan.error) throw new ApplyFailedError(plan.error);
  if (opts.mode === 'strict' && plan.blocking) throw new PlanBlockedError(plan);
  const wave = dataset.wave;
  const now = new Date();

  // 1. slug moves: archived holders reclaimed, alias rows released
  for (const r of plan.slugRewrites) await tx.recommendationNode.update({ where: { id: r.id }, data: { slug: r.slug } });
  if (plan.aliasDeletes.length) await tx.recommendationNodeSlugAlias.deleteMany({ where: { slug: { in: plan.aliasDeletes } } });

  // 2. node updates (a chain of renames goes through temporary slugs)
  const byId = new Map(state.nodes.map((n) => [n.id, n]));
  const renames = plan.updates.filter((u) => u.patch.slug !== undefined);
  const oldSlugs = new Set(renames.map((u) => byId.get(u.id)?.slug));
  if (renames.some((u) => oldSlugs.has(u.patch.slug) && byId.get(u.id)?.slug !== u.patch.slug)) {
    for (const u of renames) await tx.recommendationNode.update({ where: { id: u.id }, data: { slug: `~tmp-${u.id}` } });
  }
  for (const u of plan.updates) {
    const { metadata, field_provenance, ...rest } = u.patch as Partial<NodeRow>;
    // A field write by the dataset stamps its provenance (when) and bumps the editor's concurrency token.
    const prov = field_provenance ? Object.fromEntries(Object.entries(field_provenance).map(([f, p]) => [f, p.source === 'dataset' && !p.at ? { ...p, at: now.toISOString() } : p])) : undefined;
    const fieldWrite = field_provenance !== undefined || metadata !== undefined || ['url', 'public_note', 'hop', 'publisher', 'genre', 'indie_status'].some((k) => k in rest);
    await tx.recommendationNode.update({
      where: { id: u.id },
      data: { ...rest, ...(metadata !== undefined ? { metadata: metadata as any } : {}), ...(prov ? { field_provenance: prov as any } : {}), ...(fieldWrite ? { edit_version: { increment: 1 } } : {}) } as any,
    });
  }

  // 3. creates, aliases, identifiers
  for (const part of chunks(plan.creates)) {
    await tx.recommendationNode.createMany({ data: part.map((n) => ({ ...n, metadata: n.metadata as any, field_provenance: (n.field_provenance ?? {}) as any })) });
  }
  for (const part of chunks(plan.aliasAdds)) await tx.recommendationNodeSlugAlias.createMany({ data: part, skipDuplicates: true });
  for (const part of chunks(plan.identAdds)) {
    await tx.recommendationIdentifier.createMany({ data: part.map((i) => ({ ...i, source: 'dataset' })), skipDuplicates: true });
  }

  // 4. merges (they re-take the lock, a no-op inside this transaction)
  const merged: MergeResult[] = [];
  for (const m of plan.merges) merged.push(await mergeNodes(tx, m.survivor_id, m.loser_id, hooks, wave, { acknowledgeDroppedAdminFields: true }));

  // 5. archive nodes absent from the dataset (never delete)
  for (const part of chunks(plan.archives)) {
    await tx.recommendationNode.updateMany({ where: { id: { in: part }, status: 'active' }, data: { status: 'archived', archived_in_wave: wave, archived_at: now } });
  }

  // 6. edges, planned against the rows as they are now (after any merge repointing)
  const edgeRows = await tx.recommendationEdge.findMany();
  const edges = planEdges(dataset.edges, plan.bindings, edgeRows as any, new Map(), wave);
  for (const part of chunks(edges.creates)) await tx.recommendationEdge.createMany({ data: part.map((e) => ({ ...e, metadata: e.metadata as any })) });
  for (const u of edges.updates) await tx.recommendationEdge.update({ where: { id: u.id }, data: u.patch as any });
  for (const part of chunks(edges.retires)) {
    await tx.recommendationEdge.updateMany({ where: { id: { in: part }, status: 'active' }, data: { status: 'retired', retired_in_wave: wave } });
  }

  // 7. shortlist snapshot (only when it differs)
  if (plan.shortlist.changed) {
    await tx.recommendationShortlistItem.deleteMany({});
    await tx.recommendationShortlistGroup.deleteMany({});
    await tx.recommendationShortlistGroup.createMany({ data: plan.shortlist.groups });
    for (const part of chunks(plan.shortlist.items)) await tx.recommendationShortlistItem.createMany({ data: part });
  }

  const summary: PlanSummary = {
    ...plan.summary,
    merged: merged.length,
    edges_added: edges.creates.length,
    edges_updated: edges.updates.length,
    edges_retired: edges.retires.length,
  };
  plan.summary = summary;
  plan.edges = edges;
  return { plan, summary, merges: merged, duration_ms: Date.now() - started };
}

export { changeCount };
