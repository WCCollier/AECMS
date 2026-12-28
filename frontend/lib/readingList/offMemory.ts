/**
 * Remembered-404 memory (PRD 17, 9.9.0). It only saves repeat overlay calls from non-owners during `owner` QA and
 * must never keep controls hidden after the key changes: honoured only when the page is still rendered as `owner`,
 * the stored flag is `owner`, and the entry is under 10 minutes old; otherwise ignored and deleted.
 */
export const OFF_MEMORY_TTL_MS = 10 * 60_000;
export const offKey = (userId: string) => `rl.off:${userId}`;

export type PublicFlag = 'off' | 'owner' | 'on';

/** True when the call should be skipped. Stale or mismatched entries are removed. */
export function offMemoryHonoured(userId: string, renderedFlag: PublicFlag, now = Date.now(), storage: Storage | undefined = safeSession()): boolean {
  if (!storage) return false;
  const raw = storage.getItem(offKey(userId));
  if (!raw) return false;
  try {
    const v = JSON.parse(raw) as { flag?: string; at?: number };
    if (renderedFlag === 'owner' && v.flag === 'owner' && typeof v.at === 'number' && now - v.at < OFF_MEMORY_TTL_MS && now >= v.at) return true;
  } catch {
    /* fall through to delete */
  }
  storage.removeItem(offKey(userId));
  return false;
}

/** Written only for an `owner` render that got a 404. A 404 under `on` is never stored. */
export function rememberOff(userId: string, renderedFlag: PublicFlag, now = Date.now(), storage: Storage | undefined = safeSession()): void {
  if (!storage || renderedFlag !== 'owner') return;
  storage.setItem(offKey(userId), JSON.stringify({ flag: 'owner', at: now }));
}

export function clearOffMemory(storage: Storage | undefined = safeSession()): void {
  if (!storage) return;
  for (const k of Object.keys(storage)) if (k.startsWith('rl.off:')) storage.removeItem(k);
}

function safeSession(): Storage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}
