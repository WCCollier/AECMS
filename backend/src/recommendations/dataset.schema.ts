import { z } from 'zod';

/** Largest accepted dataset, measured on its JSON text. */
/** Dataset caps. Raised from 2000 nodes / 5000 edges / 2 MiB; the reading-list scoring and the UI stay linear in these. */
export const MAX_DATASET_NODES = 4000;
export const MAX_DATASET_EDGES = 10000;
export const MAX_DATASET_BYTES = 5 * 1024 * 1024;
const DATASET_TOO_LARGE = `Dataset is larger than ${MAX_DATASET_BYTES / (1024 * 1024)} MB`;

const HTML_TAG = /<\/?[a-z!][^>]*>/i;

/** Plain text only: anything that looks like an HTML tag is refused, never stripped silently. */
const text = (max: number) =>
  z.string().max(max).refine((v) => !HTML_TAG.test(v), 'HTML is not allowed; use plain text');
const optText = (max = 1000) => text(max).optional();

const httpsUrl = z
  .string()
  .max(2048)
  .refine((v) => {
    try {
      return new URL(v).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be an https:// URL');

/** An optional https URL where an empty string means "none". */
const optUrl = z.preprocess((v) => (v === '' || v === null ? undefined : v), httpsUrl.optional());

const slug = z.string().max(120).regex(/^[a-z0-9-]+$/, 'Node ids use a-z, 0-9 and hyphens');

const NodeSchema = z.object({
  id: slug,
  type: z.enum(['reviewer', 'author', 'book']),
  name: text(200).min(1),
  author: optText(),
  publisher: optText(),
  genre: optText(),
  tone: optText(),
  cautions: optText(),
  first_seen: optText(),
  indie_status: z.enum(['indie', 'small-press', 'trad-exception', 'unknown']),
  hop: z.number().int().min(0),
  url: optUrl,
  public_note: optText(300),
  // Optional identity fields (PRD 17, 8.2). Retained so a graph export re-validates and re-uploads cleanly.
  // They are dataset-only: toPublicPayload() removes them from every public read.
  uid: z.string().uuid().optional(),
  identifiers: z.array(z.object({ kind: text(24).min(1), value: text(60).min(1) })).max(20).optional(),
  aliases: z.array(text(200)).max(10).optional(),
  previous_ids: z.array(slug).max(5).optional(),
  merges: z.array(slug).max(5).optional(),
});

/**
 * What the node field editor accepts: the same validators as NodeSchema, every field optional, `null` clears an optional one.
 * Identity (id, uid, name -> match key, type), slug, status and merge state are deliberately not editable here.
 */
export const NodeFieldEditSchema = z
  .object({
    url: z.preprocess((v) => (v === '' ? null : v), httpsUrl.nullable()),
    public_note: z.preprocess((v) => (v === '' ? null : v), text(300).nullable()),
    tone: z.preprocess((v) => (v === '' ? null : v), text(1000).nullable()),
    cautions: z.preprocess((v) => (v === '' ? null : v), text(1000).nullable()),
    publisher: z.preprocess((v) => (v === '' ? null : v), text(1000).nullable()),
    genre: z.preprocess((v) => (v === '' ? null : v), text(1000).nullable()),
    hop: z.number().int().min(0),
    indie_status: z.enum(['indie', 'small-press', 'trad-exception', 'unknown']),
  })
  .partial()
  .strict();
export type NodeFieldEdit = z.infer<typeof NodeFieldEditSchema>;

const EdgeSchema = z
  .object({
    id: text(100).min(1),
    from: z.string().max(120),
    to: z.string().max(120),
    relation: z.enum(['reviewed-positively', 'recommends', 'blurbed', 'co-publishes']),
    edge_type: z.enum(['full-review', 'explicit-recommendation', 'blurb', 'passing-mention', 'authorship']),
    platform: optText(),
    source_url: httpsUrl,
    archive_url: optUrl,
    source_status: z.enum(['live', 'archived', 'dead-no-archive', 'unverified']).optional(),
    date_found: z.string().max(120),
    public_note: optText(300),
  })
  .refine((e) => e.relation !== 'co-publishes' || e.edge_type === 'authorship', {
    path: ['edge_type'],
    message: "A 'co-publishes' edge must have edge_type 'authorship'",
  });

const ShortlistSchema = z.object({
  reader_type: text(200).min(1),
  blurb: optText(300),
  items: z.array(
    z.object({
      node_id: z.string(),
      why: text(300),
      quote: optText(500),
      source_url: optUrl,
    }),
  ),
});

export const DatasetSchema = z
  .object({
    schema_version: z.literal(1),
    generated_at: z.iso.datetime({ offset: true }),
    wave: z.number().int().min(1),
    seeds: z.array(z.string()),
    nodes: z.array(NodeSchema).max(MAX_DATASET_NODES),
    edges: z.array(EdgeSchema).max(MAX_DATASET_EDGES),
    shortlist: z.array(ShortlistSchema).default([]),
  })
  .superRefine((d, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const ids = new Set<string>();
    d.nodes.forEach((n, i) => {
      if (ids.has(n.id)) issue(['nodes', i, 'id'], `Duplicate node id "${n.id}"`);
      ids.add(n.id);
    });
    const uids = new Set<string>();
    d.nodes.forEach((n, i) => {
      if (!n.uid) return;
      if (uids.has(n.uid)) issue(['nodes', i, 'uid'], `Duplicate node uid "${n.uid}"`);
      uids.add(n.uid);
    });
    const edgeIds = new Set<string>();
    d.edges.forEach((e, i) => {
      if (edgeIds.has(e.id)) issue(['edges', i, 'id'], `Duplicate edge id "${e.id}"`);
      edgeIds.add(e.id);
      if (!ids.has(e.from)) issue(['edges', i, 'from'], `Unknown node "${e.from}"`);
      if (!ids.has(e.to)) issue(['edges', i, 'to'], `Unknown node "${e.to}"`);
    });
    d.seeds.forEach((s, i) => {
      if (!ids.has(s)) issue(['seeds', i], `Seed "${s}" is not a node`);
    });
    d.shortlist.forEach((g, gi) =>
      g.items.forEach((it, ii) => {
        if (!ids.has(it.node_id)) issue(['shortlist', gi, 'items', ii, 'node_id'], `Unknown node "${it.node_id}"`);
      }),
    );
  });

export type Dataset = z.infer<typeof DatasetSchema>;
export type DatasetNode = z.infer<typeof NodeSchema>;
export type DatasetEdge = z.infer<typeof EdgeSchema>;

export type ParseResult = { ok: true; data: Dataset } | { ok: false; errors: string[] };

/** Validates an object or a JSON string. Never throws. */
export function parseDataset(input: unknown): ParseResult {
  let raw = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > MAX_DATASET_BYTES) return { ok: false, errors: [DATASET_TOO_LARGE] };
    try {
      raw = JSON.parse(input);
    } catch {
      return { ok: false, errors: ['Dataset is not valid JSON'] };
    }
  } else {
    let size = 0;
    try {
      size = Buffer.byteLength(JSON.stringify(input) ?? '');
    } catch {
      return { ok: false, errors: ['Dataset is not valid JSON'] };
    }
    if (size > MAX_DATASET_BYTES) return { ok: false, errors: [DATASET_TOO_LARGE] };
  }
  const res = DatasetSchema.safeParse(raw);
  if (res.success) return { ok: true, data: res.data };
  const errors = res.error.issues.slice(0, 20).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  return { ok: false, errors };
}

export interface DatasetStats {
  nodes: number;
  edges: number;
  authors: number;
  reviewers: number;
  books: number;
}

export function computeStats(d: Dataset): DatasetStats {
  const count = (t: string) => d.nodes.filter((n) => n.type === t).length;
  return { nodes: d.nodes.length, edges: d.edges.length, authors: count('author'), reviewers: count('reviewer'), books: count('book') };
}

export interface ReachabilityReport {
  unreachable_node_ids: string[];
  unreachable_count: number;
  new_seed_ids: string[];
  removed_seed_ids: string[];
  warnings: string[];
}

const isAuthorship = (e: DatasetEdge) => e.edge_type === 'authorship' || e.relation === 'co-publishes';

/**
 * Seed-reachability invariant. BFS from `next.seeds`; authorship edges are walked both ways
 * (a recommended book leads back to its author), every other edge only from -> to.
 * Nodes the walk never reaches are orphans; seeds absent from the live dataset are new roots
 * the owner must consciously accept.
 */
export function analyzeReachability(next: Dataset, current: Dataset | null): ReachabilityReport {
  const out = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    const l = out.get(a);
    if (l) l.push(b);
    else out.set(a, [b]);
  };
  for (const e of next.edges) {
    link(e.from, e.to);
    if (isAuthorship(e)) link(e.to, e.from);
  }
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const s of next.seeds) {
    if (!seen.has(s)) {
      seen.add(s);
      queue.push(s);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    for (const n of out.get(queue[i]) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  const unreachable_node_ids = next.nodes.map((n) => n.id).filter((id) => !seen.has(id)).sort();
  const curSeeds = new Set(current?.seeds ?? []);
  const nextSeeds = new Set(next.seeds);
  const new_seed_ids = current ? [...nextSeeds].filter((s) => !curSeeds.has(s)).sort() : [];
  const removed_seed_ids = current ? [...curSeeds].filter((s) => !nextSeeds.has(s)).sort() : [];

  const warnings: string[] = [];
  if (new_seed_ids.length) warnings.push(`New seed(s) not in the live dataset: ${new_seed_ids.join(', ')}`);
  if (unreachable_node_ids.length) {
    warnings.push(`${unreachable_node_ids.length} node(s) are not reachable from any seed: ${unreachable_node_ids.join(', ')}`);
  }
  return { unreachable_node_ids, unreachable_count: unreachable_node_ids.length, new_seed_ids, removed_seed_ids, warnings };
}

export interface DatasetDiff extends ReachabilityReport {
  node_delta: number;
  edge_delta: number;
  nodes_added: number;
  nodes_removed: number;
}

/** What a draft would change compared with the live dataset. */
export function diffDatasets(next: Dataset, current: Dataset | null): DatasetDiff {
  const cur = new Set((current?.nodes ?? []).map((n) => n.id));
  const nxt = new Set(next.nodes.map((n) => n.id));
  return {
    node_delta: next.nodes.length - (current?.nodes.length ?? 0),
    edge_delta: next.edges.length - (current?.edges.length ?? 0),
    nodes_added: [...nxt].filter((id) => !cur.has(id)).length,
    nodes_removed: [...cur].filter((id) => !nxt.has(id)).length,
    ...analyzeReachability(next, current),
  };
}
