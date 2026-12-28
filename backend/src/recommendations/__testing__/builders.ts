import { Dataset, parseDataset } from '../dataset.schema';
import { applyDataset } from '../identity/apply-dataset';
import { assemblePayload } from '../identity/assemble';
import { loadState } from '../identity/db-state';
import { StoredImportPlan, emptyImportPlan } from '../identity/import-plan';
import { ApplyMode } from '../identity/plan-apply';
import { RecommendationNodeHook } from '../identity/types';

const titleCase = (s: string) => s.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

export const node = (id: string, type: 'book' | 'author' | 'reviewer' = 'book', over: Record<string, unknown> = {}) => ({
  id,
  type,
  name: titleCase(id),
  ...(type === 'book' ? { author: 'Some Author' } : {}),
  indie_status: 'indie',
  hop: 1,
  ...over,
});

export const edge = (id: string, from: string, to: string, over: Record<string, unknown> = {}) => ({
  id,
  from,
  to,
  relation: 'recommends',
  edge_type: 'explicit-recommendation',
  source_url: `https://src.example/${id}`,
  date_found: '2026-11-01',
  ...over,
});

/** A parsed, valid dataset. Throws when the builder input is not valid. */
export function ds(opts: { wave?: number; seeds?: string[]; nodes: any[]; edges?: any[]; shortlist?: any[] }): Dataset {
  const res = parseDataset({
    schema_version: 1,
    generated_at: '2026-12-01T00:00:00Z',
    wave: opts.wave ?? 1,
    seeds: opts.seeds ?? [opts.nodes[0].id],
    nodes: opts.nodes,
    edges: opts.edges ?? [],
    shortlist: opts.shortlist ?? [],
  });
  if (!res.ok) throw new Error(`Invalid test dataset: ${res.errors.join('; ')}`);
  return res.data;
}

export const plan = (p: Partial<StoredImportPlan> = {}): StoredImportPlan => ({ ...emptyImportPlan(), saved_at: '2026-12-27T00:00:00.000Z', saved_by: 'u', ...p });

/** A plan that explicitly acknowledges the archive of every node absent from the snapshot (required whenever any would be). */
export const archiveOk = (p: Partial<StoredImportPlan> = {}): StoredImportPlan =>
  plan({ ...p, ack: { ...emptyImportPlan().ack, ...(p.ack ?? {}), mass_archive: true } });

/** Applies inside a (rollback-capable) fake transaction. */
export async function applyTo(prisma: any, dataset: Dataset, opts: { mode?: ApplyMode; importPlan?: StoredImportPlan | null; hooks?: RecommendationNodeHook[] } = {}) {
  return prisma.$transaction((tx: any) => applyDataset(tx, dataset, { mode: opts.mode ?? 'strict', importPlan: opts.importPlan ?? null, hooks: opts.hooks }));
}

export async function assembled(prisma: any, dataset: Dataset) {
  return assemblePayload(await loadState(prisma), { schema_version: 1, generated_at: dataset.generated_at, wave: dataset.wave });
}

export const nodesBySlug = (prisma: any) => new Map<string, any>(prisma.__tables.recommendationNode.map((n: any) => [n.slug, n]));
export const uidOf = (prisma: any, slug: string): string => {
  const n = prisma.__tables.recommendationNode.find((x: any) => x.slug === slug);
  if (!n) throw new Error(`no node ${slug}`);
  return n.id;
};
