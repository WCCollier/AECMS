import { authorKey, normTitle } from './normalize';
import { GraphState, NodeRow } from './types';
import { canonicalJson, sha256Hex } from './public-payload';

/** Metadata keys (beyond tone, cautions, first_seen) the public payload may carry. Empty for now. */
export const PUBLIC_NODE_METADATA_KEYS: readonly string[] = [];
const TOP_LEVEL_METADATA_KEYS = ['tone', 'cautions', 'first_seen'] as const;

export interface AssembleMeta {
  schema_version: 1;
  generated_at: string;
  wave: number;
}

const bySort = <T extends { sort_order: number }>(a: T, b: T) => a.sort_order - b.sort_order;

/**
 * Tables -> public payload (PRD 17, 8.8). Active nodes, and active edges whose endpoints are both active.
 * Omits null/undefined; preserves order through sort_order; seeds follow `metadata.seed_rank`.
 * Emits `uid` (tables mode only) right after `id`. Never emits identifiers, aliases, previous_ids or merges.
 */
export function assemblePayload(state: GraphState, meta: AssembleMeta) {
  const active = state.nodes.filter((n) => n.status === 'active').sort((a, b) => bySort(a, b) || a.slug.localeCompare(b.slug));
  const slugOf = new Map(active.map((n) => [n.id, n.slug]));

  const nodes = active.map((n) => {
    const o: Record<string, unknown> = { id: n.slug, uid: n.id, type: n.kind, name: n.name };
    const put = (k: string, v: unknown) => {
      if (v !== null && v !== undefined) o[k] = v;
    };
    put('author', n.author_name);
    put('publisher', n.publisher);
    put('genre', n.genre);
    for (const k of TOP_LEVEL_METADATA_KEYS) put(k, n.metadata?.[k]);
    o.indie_status = n.indie_status;
    o.hop = n.hop;
    put('url', n.url);
    put('public_note', n.public_note);
    for (const k of PUBLIC_NODE_METADATA_KEYS) put(k, n.metadata?.[k]);
    return o;
  });

  const edges = state.edges
    .filter((e) => e.status === 'active' && slugOf.has(e.source_node_id) && slugOf.has(e.target_node_id))
    .sort(bySort)
    .map((e) => {
      const o: Record<string, unknown> = { id: e.public_id, from: slugOf.get(e.source_node_id), to: slugOf.get(e.target_node_id), relation: e.relation, edge_type: e.edge_type };
      const put = (k: string, v: unknown) => {
        if (v !== null && v !== undefined) o[k] = v;
      };
      put('platform', e.platform);
      o.source_url = e.source_url;
      put('archive_url', e.archive_url);
      put('source_status', e.source_status);
      o.date_found = e.date_found;
      put('public_note', e.public_note);
      return o;
    });

  const rank = (n: NodeRow) => (typeof n.metadata?.seed_rank === 'number' ? (n.metadata.seed_rank as number) : n.sort_order);
  const seeds = active
    .filter((n) => n.is_seed)
    .sort((a, b) => rank(a) - rank(b) || a.slug.localeCompare(b.slug))
    .map((n) => n.slug);

  const itemsByGroup = new Map<string, typeof state.items>();
  for (const it of state.items) {
    const l = itemsByGroup.get(it.group_id);
    if (l) l.push(it);
    else itemsByGroup.set(it.group_id, [it]);
  }
  const shortlist = [...state.groups].sort(bySort).map((g) => {
    const o: Record<string, unknown> = { reader_type: g.reader_type };
    if (g.blurb !== null && g.blurb !== undefined) o.blurb = g.blurb;
    o.items = (itemsByGroup.get(g.id) ?? [])
      .filter((it) => slugOf.has(it.node_id))
      .sort(bySort)
      .map((it) => {
        const i: Record<string, unknown> = { node_id: slugOf.get(it.node_id), why: it.why };
        if (it.quote !== null && it.quote !== undefined) i.quote = it.quote;
        if (it.source_url !== null && it.source_url !== undefined) i.source_url = it.source_url;
        return i;
      });
    return o;
  });

  return { schema_version: meta.schema_version, generated_at: meta.generated_at, wave: meta.wave, seeds, nodes, edges, shortlist };
}

export interface MatchIndexBook {
  uid: string;
  slug: string;
  tk: string;
  ak: string;
  isbn: string[];
  asin: string[];
  gr: string[];
  alias: string[];
}

/** The reading-list match index (PRD 17, 8.8): active books only. Built in PR 0, served from PR 1. */
export function buildMatchIndex(state: GraphState, wave: number) {
  const idents = new Map<string, typeof state.identifiers>();
  for (const i of state.identifiers) {
    const l = idents.get(i.node_id);
    if (l) l.push(i);
    else idents.set(i.node_id, [i]);
  }
  const vals = (nodeId: string, kind: string) =>
    (idents.get(nodeId) ?? [])
      .filter((i) => i.kind === kind)
      .map((i) => i.value_norm)
      .sort();
  const books: MatchIndexBook[] = state.nodes
    .filter((n) => n.status === 'active' && n.kind === 'book')
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((n) => ({
      uid: n.id,
      slug: n.slug,
      tk: normTitle(n.name),
      ak: authorKey(n.author_name ?? ''),
      isbn: vals(n.id, 'isbn'),
      asin: vals(n.id, 'asin'),
      gr: vals(n.id, 'goodreads_book_id'),
      alias: vals(n.id, 'title_alias'),
    }));
  const etag = sha256Hex(canonicalJson({ wave, books }));
  return { etag, wave, books };
}
