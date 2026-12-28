import { safeReturnTo } from './safeReturnTo';

/**
 * Browser-local return path across register -> verify -> login (PRD 17, D8 and 9.5). Key `aecms_return_to`,
 * value `{path, exp}`, 14-day TTL. The stored path is re-validated with safeReturnTo on read and cleared on use.
 * Never used by the backstage login.
 */
export const RETURN_KEY = 'aecms_return_to';
export const RETURN_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const store = (): Storage | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

/** Stores `path` (validated); returns false when it is not a usable path. */
export function setReturnPath(path: string | null | undefined, now = Date.now()): boolean {
  const safe = safeReturnTo(path);
  if (safe === '/') return false;
  store()?.setItem(RETURN_KEY, JSON.stringify({ path: safe, exp: now + RETURN_TTL_MS }));
  return true;
}

/** The stored path when present, unexpired and valid; does not clear it. */
export function peekReturnPath(now = Date.now()): string | null {
  const s = store();
  const raw = s?.getItem(RETURN_KEY);
  if (!s || !raw) return null;
  try {
    const v = JSON.parse(raw) as { path?: string; exp?: number };
    if (typeof v.exp === 'number' && v.exp > now) {
      const safe = safeReturnTo(v.path);
      if (safe !== '/') return safe;
    }
  } catch {
    /* corrupt entry: drop it */
  }
  s.removeItem(RETURN_KEY);
  return null;
}

export function clearReturnPath(): void {
  store()?.removeItem(RETURN_KEY);
}

/** Reads and clears. */
export function consumeReturnPath(now = Date.now()): string | null {
  const p = peekReturnPath(now);
  clearReturnPath();
  return p;
}
