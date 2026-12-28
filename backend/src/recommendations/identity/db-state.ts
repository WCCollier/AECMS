import type { Prisma } from '@prisma/client';
import { AssembleMeta, assemblePayload, buildMatchIndex } from './assemble';
import { checksumOf } from './public-payload';
import { GraphState, RecommendationNodeHook } from './types';

export type Tx = Prisma.TransactionClient;

/** The advisory lock every graph writer takes. Transaction-scoped: safe on the Neon pooler. */
export async function lockGraph(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('recommendations_graph'))`;
}

/** Serialises draft creation (dedup lookup + insert) without waiting behind a long graph write. */
export async function lockDraftCreation(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('recommendations_draft_create'))`;
}

export const GRAPH_STATE_KEY = 'graph';

export interface GraphStateRow {
  revision: number;
  last_publish_revision: number;
  last_dataset_id: string | null;
}

/** The one-row graph state (monotonic revision). Initialized on first use if the migration's seed row is missing. */
export async function readGraphState(client: Tx | any): Promise<GraphStateRow> {
  const row = await client.recommendationGraphState.findUnique({ where: { key: GRAPH_STATE_KEY } });
  if (row) return { revision: row.revision, last_publish_revision: row.last_publish_revision, last_dataset_id: row.last_dataset_id ?? null };
  const init = { key: GRAPH_STATE_KEY, revision: 0, last_publish_revision: 0, last_dataset_id: null };
  await client.recommendationGraphState.upsert({ where: { key: GRAPH_STATE_KEY }, create: init, update: {} });
  return { revision: 0, last_publish_revision: 0, last_dataset_id: null };
}

/**
 * Bumps the graph revision by one and returns the new value. MUST be called inside a transaction that already holds
 * the graph advisory lock (so the read-increment-write cannot interleave). A publish also records itself as the
 * latest publish (`last_publish_revision`, `last_dataset_id`).
 */
export async function bumpRevision(tx: Tx | any, opts: { publishedDatasetId?: string } = {}): Promise<number> {
  const cur = await readGraphState(tx);
  const revision = cur.revision + 1;
  const data = opts.publishedDatasetId
    ? { revision, last_publish_revision: revision, last_dataset_id: opts.publishedDatasetId }
    : { revision };
  await tx.recommendationGraphState.upsert({
    where: { key: GRAPH_STATE_KEY },
    create: { key: GRAPH_STATE_KEY, revision, last_publish_revision: opts.publishedDatasetId ? revision : cur.last_publish_revision, last_dataset_id: opts.publishedDatasetId ?? cur.last_dataset_id },
    update: data,
  });
  return revision;
}

/** The wave the NEXT publish will be assigned: the highest wave ever published, plus one. */
export async function nextPublishWave(client: Tx | any): Promise<number> {
  const prev = await client.recommendationDataset.findFirst({ where: { published_at: { not: null } }, orderBy: { wave: 'desc' }, select: { wave: true } });
  return (prev?.wave ?? 0) + 1;
}

/** Shared form of the graph lock: reading-list writers wait for a running publish or merge, but not for each other. */
export async function lockGraphShared(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('recommendations_graph'))`;
}

/** Loads every graph table in a few queries (sequentially: one connection inside a transaction). */
export async function loadState(tx: Tx | any): Promise<GraphState> {
  const nodes = await tx.recommendationNode.findMany({ orderBy: { sort_order: 'asc' } });
  const aliases = await tx.recommendationNodeSlugAlias.findMany();
  const identifiers = await tx.recommendationIdentifier.findMany();
  const edges = await tx.recommendationEdge.findMany({ orderBy: { sort_order: 'asc' } });
  const groups = await tx.recommendationShortlistGroup.findMany({ orderBy: { sort_order: 'asc' } });
  const items = await tx.recommendationShortlistItem.findMany({ orderBy: { sort_order: 'asc' } });
  return { nodes, aliases, identifiers, edges, groups, items } as GraphState;
}

/** Reader counts from every registered hook (PR 1); an empty hook list means zero readers. */
export async function countReaders(hooks: RecommendationNodeHook[], nodeIds: string[]): Promise<Map<string, number>> {
  const total = new Map<string, number>();
  for (const h of hooks) {
    for (const [id, n] of await h.countReaders(nodeIds)) total.set(id, (total.get(id) ?? 0) + n);
  }
  return total;
}

export interface BuiltReadModels {
  graph: { payload: ReturnType<typeof assemblePayload>; etag: string };
  match: { body: ReturnType<typeof buildMatchIndex>; etag: string };
}

export function buildReadModels(state: GraphState, meta: AssembleMeta): BuiltReadModels {
  const payload = assemblePayload(state, meta);
  const body = buildMatchIndex(state, meta.wave);
  return { graph: { payload, etag: checksumOf(payload) }, match: { body, etag: body.etag } };
}

export async function writeReadModels(tx: Tx | any, datasetId: string, wave: number, built: BuiltReadModels): Promise<void> {
  const rows: [string, unknown, string][] = [
    ['graph', built.graph.payload, built.graph.etag],
    ['match_index', built.match.body, built.match.etag],
  ];
  for (const [key, body, etag] of rows) {
    await tx.recommendationPublishedGraph.upsert({
      where: { key },
      create: { key, dataset_id: datasetId, wave, etag, body: body as any },
      update: { dataset_id: datasetId, wave, etag, body: body as any, generated_at: new Date() },
    });
  }
}
