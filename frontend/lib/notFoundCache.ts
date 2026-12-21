/**
 * Short-lived in-memory memory of "this path is not a page" answers.
 *
 * Bots request endless random paths; each one would otherwise cost a backend lookup (and a
 * database wake). Only 404s are remembered, for a short time, so a page created or published
 * a moment ago appears within TTL_MS. Successful lookups are never cached here.
 */
export const NOT_FOUND_TTL_MS = 30_000;
const MAX_ENTRIES = 500;

const store = new Map<string, number>(); // key -> expiry timestamp

export function isKnownNotFound(key: string, now = Date.now()): boolean {
  const expiry = store.get(key);
  if (expiry === undefined) return false;
  if (expiry <= now) {
    store.delete(key);
    return false;
  }
  return true;
}

export function rememberNotFound(key: string, now = Date.now()): void {
  if (store.size >= MAX_ENTRIES) {
    // Drop expired entries first, then the oldest, so memory stays bounded under a flood.
    for (const [k, exp] of store) if (exp <= now) store.delete(k);
    while (store.size >= MAX_ENTRIES) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
  }
  store.set(key, now + NOT_FOUND_TTL_MS);
}

export function clearNotFoundCache(): void {
  store.clear();
}
