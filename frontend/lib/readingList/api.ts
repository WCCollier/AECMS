import api from '@/lib/api';
import type { MatchIndex } from './matcher';
import type { ReadItem } from './scoring';

/** Shapes of the /recommendations/me/* endpoints (PRD 17, 9.4). */
export interface ListItem {
  id: string;
  node: { id: string; slug: string; name: string; author: string | null; status: 'active' | 'archived'; archived_in_wave: number | null } | null;
  rating: number | null;
  rating_source: 'manual' | 'import' | null;
  read_at: string | null;
  source: string;
  match_method: string | null;
  created_at: string;
  updated_at: string;
}
/** The member's own node ("This is me"); `status` is not `active` when the node has left the graph (linked but inactive). */
export interface SelfNode {
  id: string;
  slug: string;
  name: string;
  kind: 'reviewer' | 'author';
  status: 'active' | 'archived' | 'merged';
}
export interface SelfBook {
  id: string;
  slug: string;
  name: string;
  author: string | null;
}
export interface SelfState {
  self_node: SelfNode | null;
  /** Active books the linked node recommended or reviewed that are neither in the list nor dismissed. */
  unmarked_self_books: SelfBook[];
}
export interface ReadingListResponse extends Partial<SelfState> {
  items: ListItem[];
  unmatched?: { id: string; match_state: string; title: string; author: string | null; rating: number | null; read_at: string | null; source: string }[];
  counts: { matched: number; archived: number; unmatched: number };
  profile: { keep_unmatched: boolean; consented_at: string | null; last_import_at: string | null; last_import_source: string | null };
  recommendations_path: string;
}
export interface SummaryResponse {
  enabled: boolean;
  total: number;
  archived: number;
  last_import_at: string | null;
  recommendations_path: string;
}
export interface ImportItem {
  source_key?: string;
  node_id?: string;
  match_state: 'matched' | 'unmatched' | 'dismissed';
  match_method?: 'identifier' | 'title_author' | 'fuzzy_confirmed' | 'manual' | null;
  replaces_source_key?: string;
  rating?: number;
  read_at?: string;
  source: 'goodreads' | 'storygraph' | 'manual';
  title?: string;
  author?: string;
  identifiers?: Record<string, string[]>;
}
export interface ImportResponse {
  results: { source_key: string; result: 'created' | 'updated' | 'unchanged' | 'merged' | 'rejected'; reason?: string }[];
  totals: { created: number; updated: number; unchanged: number; merged: number; rejected: number; ratings_replaced: number };
}

export const IMPORT_CHUNK = 500;
const BASE = '/recommendations';

export const getReadingList = async (includeUnmatched = false) =>
  (await api.get<ReadingListResponse>(`${BASE}/me/reading-list`, { params: includeUnmatched ? { include_unmatched: 'true' } : undefined })).data;
export const getSummary = async () => (await api.get<SummaryResponse>(`${BASE}/me/reading-list/summary`)).data;
export const putItem = async (nodeId: string, body: { rating?: number | null; read_at?: string | null }) =>
  (await api.put<{ item: ListItem; resolved_node_id: string }>(`${BASE}/me/reading-list/items/${encodeURIComponent(nodeId)}`, body)).data;
export const deleteItem = async (id: string) => void (await api.delete(`${BASE}/me/reading-list/items/${encodeURIComponent(id)}`));
export const setKeepUnmatched = async (keep: boolean) =>
  (await api.put<{ profile: ReadingListResponse['profile']; deleted_unmatched: number }>(`${BASE}/me/reading-list/profile`, { keep_unmatched: keep })).data;
export const setSelfNode = async (nodeId: string | null) => (await api.put<SelfState>(`${BASE}/me/reading-list/self-node`, { node_id: nodeId })).data;
export const markSelfBooksRead = async (nodeIds?: string[]) =>
  (await api.post<SelfState & { created: number; already_present: number; rejected: number }>(`${BASE}/me/reading-list/self-node/mark-read`, nodeIds ? { node_ids: nodeIds } : {})).data;
export const dismissSelfBooks = async (nodeIds?: string[]) => (await api.post<SelfState>(`${BASE}/me/reading-list/self-node/dismiss`, nodeIds ? { node_ids: nodeIds } : {})).data;
export const purgeReadingList = async () => (await api.delete<{ deleted_items: number }>(`${BASE}/me/reading-list`, { params: { confirm: 'true' } })).data;

/** Sends matched-only (or opted-in) rows in chunks of at most 500 and merges the totals. */
export async function importChunked(items: ImportItem[], replaceEdited: boolean, onProgress?: (done: number, total: number) => void): Promise<ImportResponse> {
  const out: ImportResponse = { results: [], totals: { created: 0, updated: 0, unchanged: 0, merged: 0, rejected: 0, ratings_replaced: 0 } };
  for (let i = 0; i < items.length; i += IMPORT_CHUNK) {
    const res = (await api.post<ImportResponse>(`${BASE}/me/reading-list/import`, { replace_edited_ratings: replaceEdited, items: items.slice(i, i + IMPORT_CHUNK) })).data;
    out.results.push(...res.results);
    for (const k of Object.keys(out.totals) as (keyof ImportResponse['totals'])[]) out.totals[k] += res.totals[k] ?? 0;
    onProgress?.(Math.min(i + IMPORT_CHUNK, items.length), items.length);
  }
  return out;
}

const ETAG_KEY = (userId: string) => `rl.matchEtag:${userId}`;
let cache: { userId: string; index: MatchIndex } | null = null;

/** Lazily loads the match index (private, ETag). Returns the cached copy on 304. */
export async function loadMatchIndex(userId: string): Promise<{ index: MatchIndex; changed: boolean }> {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(ETAG_KEY(userId)) : null;
  const headers: Record<string, string> = {};
  if (cache?.userId === userId && stored) headers['If-None-Match'] = `"${stored}"`;
  const res = await api.get<MatchIndex>(`${BASE}/match-index`, { headers, validateStatus: (s) => s === 200 || s === 304 });
  if (res.status === 304 && cache?.userId === userId) return { index: cache.index, changed: false };
  cache = { userId, index: res.data };
  const changed = stored !== res.data.etag;
  if (typeof localStorage !== 'undefined') localStorage.setItem(ETAG_KEY(userId), res.data.etag);
  return { index: res.data, changed };
}
export const matchIndexEtag = (userId: string) => (typeof localStorage !== 'undefined' ? localStorage.getItem(ETAG_KEY(userId)) : null);

/** The member's items as scoring inputs. */
export const toReadItems = (list: ReadingListResponse): ReadItem[] =>
  list.items
    .filter((i) => i.node)
    .map((i) => ({ uid: i.node!.id, slug: i.node!.slug, rating: i.rating, read_at: i.read_at, archived: i.node!.status === 'archived' }));
