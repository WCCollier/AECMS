/**
 * Helpers for the crawler-facing routes (sitemap, RSS feed): read every
 * published item from the backend, not just the first page of it.
 */

const PAGE_SIZE = 100; // the API's maximum
const MAX_PAGES = 200; // safety stop: 20,000 items

type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; json(): Promise<any> }>;

/**
 * Follow `page=1,2,…` until the listing is exhausted. Works for the API's two
 * list shapes: `{ data, meta: { total_pages } }` and a bare array.
 */
export async function fetchAllPages<T = any>(
  backend: string,
  path: string,
  options: { revalidate?: number; fetchImpl?: FetchLike } = {},
): Promise<T[]> {
  const doFetch: FetchLike = options.fetchImpl ?? (fetch as unknown as FetchLike);
  const sep = path.includes('?') ? '&' : '?';
  const all: T[] = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    let json: any;
    try {
      const res = await doFetch(`${backend}${path}${sep}page=${page}&limit=${PAGE_SIZE}`, {
        next: { revalidate: options.revalidate ?? 3600 },
      });
      if (!res.ok) break;
      json = await res.json();
    } catch {
      break;
    }

    const rows: T[] = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : [];
    all.push(...rows);

    const totalPages = json?.meta?.total_pages ?? json?.total_pages;
    if (totalPages ? page >= totalPages : rows.length < PAGE_SIZE) break;
  }
  return all;
}

interface PageLike {
  id: string;
  slug: string;
  parent_id?: string | null;
}

/**
 * Public URL path of every page (`/about`, `/author/bio`): the slugs from the
 * top of its hierarchy down. A page whose parent is not in the list (hidden or
 * unpublished) has no reachable address and is left out.
 */
export function pagePaths(pages: PageLike[]): Map<string, string> {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const out = new Map<string, string>();

  for (const page of pages) {
    const parts: string[] = [];
    let cur: PageLike | undefined = page;
    let guard = 0;
    while (cur && guard++ < 20) {
      parts.unshift(cur.slug);
      if (!cur.parent_id) break;
      cur = byId.get(cur.parent_id);
      if (!cur) {
        parts.length = 0;
        break;
      }
    }
    if (parts.length) out.set(page.id, '/' + parts.join('/'));
  }
  return out;
}
