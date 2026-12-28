/**
 * On-device store for unmatched reading-list rows (PRD 17, 9.3 and D23): IndexedDB `aecms-reading-list`,
 * object store `unmatched`, key `<user_id>:<source_key>`. The hygiene rules live in plain functions over a small
 * store interface, so they are unit tested without a browser database.
 *
 * Cleared on logout(), on every other path that removes `refresh_token` (the API client's refresh failure),
 * on account deletion, and on any login by a different user id (records not prefixed by the current user id
 * are purged). Records idle for more than 90 days are purged on the next load of the Recommendations or Account page.
 */

export interface UnmatchedRecord {
  /** `<user_id>:<source_key>` */
  key: string;
  user_id: string;
  source_key: string;
  title: string;
  author: string;
  identifiers: Record<string, string[]>;
  rating: number;
  read_at?: string;
  source: 'goodreads' | 'storygraph';
  match_state: 'unmatched' | 'dismissed';
  /** epoch ms of the last write */
  updated_at: number;
}

export interface UnmatchedBackend {
  getAll(): Promise<UnmatchedRecord[]>;
  put(rec: UnmatchedRecord): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

export const IDLE_DAYS = 90;
export const DB_NAME = 'aecms-reading-list';
export const STORE = 'unmatched';

export const recordKey = (userId: string, sourceKey: string) => `${userId}:${sourceKey}`;

export class UnmatchedStore {
  constructor(private backend: UnmatchedBackend, private now: () => number = () => Date.now()) {}

  async list(userId: string): Promise<UnmatchedRecord[]> {
    return (await this.backend.getAll()).filter((r) => r.user_id === userId && r.key === recordKey(userId, r.source_key));
  }

  async putMany(userId: string, recs: Omit<UnmatchedRecord, 'key' | 'user_id' | 'updated_at'>[]): Promise<void> {
    for (const r of recs) await this.backend.put({ ...r, user_id: userId, key: recordKey(userId, r.source_key), updated_at: this.now() });
  }

  async remove(userId: string, sourceKeys: string[]): Promise<void> {
    for (const k of sourceKeys) await this.backend.delete(recordKey(userId, k));
  }

  /** Drops every record that does not belong to `currentUserId` (D23: a different user logged in). */
  async purgeOtherUsers(currentUserId: string): Promise<number> {
    let n = 0;
    for (const r of await this.backend.getAll()) {
      if (!r.key.startsWith(`${currentUserId}:`) || r.user_id !== currentUserId) {
        await this.backend.delete(r.key);
        n++;
      }
    }
    return n;
  }

  /** Drops records not touched for IDLE_DAYS. */
  async purgeIdle(): Promise<number> {
    const cutoff = this.now() - IDLE_DAYS * 86_400_000;
    let n = 0;
    for (const r of await this.backend.getAll()) {
      if (r.updated_at < cutoff) {
        await this.backend.delete(r.key);
        n++;
      }
    }
    return n;
  }

  async clearAll(): Promise<void> {
    await this.backend.clear();
  }
}

/** The real IndexedDB backend. Every operation resolves (never rejects) when IndexedDB is unavailable, so privacy features degrade quietly. */
export function createIdbBackend(): UnmatchedBackend {
  const open = (): Promise<IDBDatabase | null> =>
    new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | null, fallback: T): Promise<T> => {
    const db = await open();
    if (!db) return fallback;
    return new Promise<T>((resolve) => {
      try {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(req ? (req.result as T) : fallback);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          resolve(fallback);
        };
      } catch {
        db.close();
        resolve(fallback);
      }
    });
  };
  return {
    getAll: () => run<UnmatchedRecord[]>('readonly', (s) => s.getAll(), []),
    put: async (rec) => void (await run('readwrite', (s) => s.put(rec), undefined)),
    delete: async (key) => void (await run('readwrite', (s) => s.delete(key), undefined)),
    clear: async () => void (await run('readwrite', (s) => s.clear(), undefined)),
  };
}

let shared: UnmatchedStore | null = null;
export const unmatchedStore = (): UnmatchedStore => (shared ??= new UnmatchedStore(createIdbBackend()));

/** Fire-and-forget clear used by logout(), the refresh-failure handler and account deletion. Never throws. */
export function clearReadingListDevice(): void {
  try {
    void unmatchedStore().clearAll().catch(() => undefined);
    if (typeof sessionStorage !== 'undefined') {
      for (const k of Object.keys(sessionStorage)) if (k.startsWith('rl.off:')) sessionStorage.removeItem(k);
    }
  } catch {
    /* privacy cleanup must never break a sign-out */
  }
}
