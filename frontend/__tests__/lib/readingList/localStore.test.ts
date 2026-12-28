/** @jest-environment node */
import { IDLE_DAYS, UnmatchedStore, recordKey, type UnmatchedBackend, type UnmatchedRecord } from '@/lib/readingList/localStore';
import { OFF_MEMORY_TTL_MS, clearOffMemory, offKey, offMemoryHonoured, rememberOff } from '@/lib/readingList/offMemory';

class MemoryBackend implements UnmatchedBackend {
  rows = new Map<string, UnmatchedRecord>();
  async getAll() { return [...this.rows.values()]; }
  async put(r: UnmatchedRecord) { this.rows.set(r.key, r); }
  async delete(k: string) { this.rows.delete(k); }
  async clear() { this.rows.clear(); }
}
const rec = (key: string) => ({ source_key: key, title: `T ${key}`, author: 'A', identifiers: {}, rating: 0, source: 'goodreads' as const, match_state: 'unmatched' as const });
const DAY = 86_400_000;

describe('IndexedDB hygiene (D23)', () => {
  it('stores user-scoped records under <user_id>:<source_key>', async () => {
    const be = new MemoryBackend();
    const s = new UnmatchedStore(be);
    await s.putMany('u1', [rec('gr:1'), rec('gr:2')]);
    await s.putMany('u2', [rec('gr:1')]);
    expect([...be.rows.keys()].sort()).toEqual(['u1:gr:1', 'u1:gr:2', 'u2:gr:1']);
    expect((await s.list('u1')).map((r) => r.source_key)).toEqual(['gr:1', 'gr:2']);
    expect(recordKey('u1', 'gr:1')).toBe('u1:gr:1');
    await s.remove('u1', ['gr:1']);
    expect((await s.list('u1')).map((r) => r.source_key)).toEqual(['gr:2']);
  });
  it('a login by a different user id purges every record not prefixed by the current user id', async () => {
    const be = new MemoryBackend();
    const s = new UnmatchedStore(be);
    await s.putMany('prev-user', [rec('gr:1'), rec('gr:2')]);
    await s.putMany('me', [rec('gr:9')]);
    expect(await s.purgeOtherUsers('me')).toBe(2);
    expect([...be.rows.keys()]).toEqual(['me:gr:9']);
    // a user id that is a prefix of another does not keep the other's records
    await s.putMany('me2', [rec('gr:3')]);
    await s.purgeOtherUsers('me');
    expect([...be.rows.keys()]).toEqual(['me:gr:9']);
  });
  it('purges records idle for more than 90 days', async () => {
    let now = Date.UTC(2026, 0, 1);
    const be = new MemoryBackend();
    const s = new UnmatchedStore(be, () => now);
    await s.putMany('u', [rec('gr:old')]);
    now += (IDLE_DAYS - 1) * DAY;
    await s.putMany('u', [rec('gr:fresh')]);
    now += 2 * DAY; // old is now 91 days idle, fresh is 2
    expect(await s.purgeIdle()).toBe(1);
    expect((await s.list('u')).map((r) => r.source_key)).toEqual(['gr:fresh']);
  });
  it('clearAll (logout, token-clearing paths, account deletion) empties the store', async () => {
    const be = new MemoryBackend();
    const s = new UnmatchedStore(be);
    await s.putMany('u', [rec('gr:1')]);
    await s.clearAll();
    expect(be.rows.size).toBe(0);
  });
});

class FakeStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const mkStorage = () => {
  const s = new FakeStorage();
  return new Proxy(s, { ownKeys: () => [...s.m.keys()], getOwnPropertyDescriptor: (t, k) => (s.m.has(String(k)) ? { enumerable: true, configurable: true, value: s.m.get(String(k)) } : Object.getOwnPropertyDescriptor(t, k)) }) as unknown as Storage;
};

describe('remembered-404 memory (PRD 17, 9.9.0)', () => {
  it('is written only for an owner render; an on render never stores a 404', () => {
    const st = mkStorage();
    rememberOff('u1', 'on', 1000, st);
    rememberOff('u1', 'off', 1000, st);
    expect(st.getItem(offKey('u1'))).toBeNull();
    rememberOff('u1', 'owner', 1000, st);
    expect(JSON.parse(st.getItem(offKey('u1'))!)).toEqual({ flag: 'owner', at: 1000 });
  });
  it('suppresses the call for under 10 minutes only, while the page is still rendered as owner', () => {
    const st = mkStorage();
    rememberOff('u1', 'owner', 0, st);
    expect(offMemoryHonoured('u1', 'owner', 60_000, st)).toBe(true);
    expect(offMemoryHonoured('u1', 'owner', OFF_MEMORY_TTL_MS - 1, st)).toBe(true);
    expect(offMemoryHonoured('u1', 'owner', OFF_MEMORY_TTL_MS, st)).toBe(false); // expired: call is made again
    expect(st.getItem(offKey('u1'))).toBeNull(); // and the stale entry is removed
  });
  it('is ignored AND removed when the same tab is then rendered with on', () => {
    const st = mkStorage();
    rememberOff('u1', 'owner', 0, st);
    expect(offMemoryHonoured('u1', 'on', 1000, st)).toBe(false);
    expect(st.getItem(offKey('u1'))).toBeNull();
  });
  it('ignores a corrupt entry and is per user id', () => {
    const st = mkStorage();
    st.setItem(offKey('u1'), '{nope');
    expect(offMemoryHonoured('u1', 'owner', 1, st)).toBe(false);
    expect(st.getItem(offKey('u1'))).toBeNull();
    rememberOff('u1', 'owner', 0, st);
    expect(offMemoryHonoured('u2', 'owner', 1, st)).toBe(false);
  });
  it('is removed on logout (clearOffMemory)', () => {
    const st = mkStorage();
    rememberOff('u1', 'owner', 0, st);
    rememberOff('u2', 'owner', 0, st);
    st.setItem('other', 'x');
    clearOffMemory(st);
    expect(st.getItem(offKey('u1'))).toBeNull();
    expect(st.getItem(offKey('u2'))).toBeNull();
    expect(st.getItem('other')).toBe('x');
  });
});
