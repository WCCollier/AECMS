/**
 * Integration tests of the reading list against a REAL Postgres (Phase 32 PR 1). Skipped unless
 * RL_TEST_DATABASE_URL is set, and refuses anything but the throwaway container on 127.0.0.1:55433
 * (never Neon): it deletes every reading-list row, recommendation_* row and test user before each test.
 *
 *   docker run -d --name cb-recs-pr1-pg -e POSTGRES_PASSWORD=throwaway -e POSTGRES_DB=recs_pr1 -p 127.0.0.1:55433:5432 postgres:17-alpine
 *   DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55433/recs_pr1 npx prisma migrate deploy
 *   RL_TEST_DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55433/recs_pr1 npx jest src/recommendations/reading-list/reading-list.int.spec.ts --runInBand
 */
import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as bcrypt from 'bcrypt';
import { mergeNodes } from '../identity/merge';
import { matchKey } from '../identity/normalize';
import { AuthService } from '../../auth/auth.service';
import { ReadingListNodeHook } from './reading-list.hooks';
import { ReadingListService, titleAuthorHash } from './reading-list.service';

const url = process.env.RL_TEST_DATABASE_URL;
const safe = !!url && /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost):55433\/[a-z0-9_]+$/i.test(url) && !/neon\.tech/i.test(url);
if (url && !safe) throw new Error('RL_TEST_DATABASE_URL must be the throwaway postgres on 127.0.0.1:55433 (and never neon.tech)');
const suite = safe ? describe : describe.skip;

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = UUID(101);
const B = UUID(102);
const BOOK1 = UUID(1);
const BOOK2 = UUID(2);
const BOOK3 = UUID(3);
const BOOK4 = UUID(4);
const PERSON = UUID(9);

suite('reading list on a real Postgres', () => {
  jest.setTimeout(60_000);
  let pool: Pool;
  let appPool: Pool;
  let prisma: PrismaClient;
  let svc: ReadingListService;
  let hook: ReadingListNodeHook;
  const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
  const recs: any = { getBackingPage: jest.fn().mockResolvedValue({ path: '/recommendations' }) };

  const wipe = async () => {
    for (const t of ['recommendation_edges', 'user_reading_items', 'user_reading_profiles', 'recommendation_identifiers', 'recommendation_node_slug_aliases']) await pool.query(`DELETE FROM "${t}"`);
    await pool.query("UPDATE recommendation_nodes SET merged_into_id = NULL, status = 'active'");
    await pool.query('DELETE FROM recommendation_nodes');
    await pool.query("DELETE FROM users WHERE email LIKE '%@rl-test.local'");
  };
  const addNode = async (id: string, name: string, over: { kind?: string; status?: string; author?: string; archived_in_wave?: number; merged_into?: string } = {}) => {
    const kind = over.kind ?? 'book';
    const author = over.author ?? 'Some Author';
    await pool.query(
      `INSERT INTO recommendation_nodes (id, slug, kind, name, author_name, match_key, first_wave, last_wave, updated_at, status, archived_in_wave, merged_into_id)
       VALUES ($1, $2, $3, $4, $5, $6, 1, 1, now(), $7, $8, $9)`,
      [id, `slug-${id.slice(-4)}`, kind, name, kind === 'book' ? author : null, matchKey(kind, name, author), over.status ?? 'active', over.archived_in_wave ?? null, over.merged_into ?? null],
    );
  };
  const addEdge = (from: string, to: string, over: { relation?: string; edge_type?: string; status?: string } = {}) =>
    pool.query(
      `INSERT INTO recommendation_edges (id, evidence_key, public_id, source_node_id, target_node_id, relation, edge_type, source_url, source_url_key, date_found, first_wave, last_wave, updated_at, status)
       VALUES (gen_random_uuid()::text, md5(random()::text) || md5(random()::text), 'e', $1, $2, $3, $4, 'https://x.test/a', 'x.test/a', '2026-01-01', 1, 1, now(), $5)`,
      [from, to, over.relation ?? 'reviewed-positively', over.edge_type ?? 'full-review', over.status ?? 'active'],
    );
  const addIdent = (nodeId: string, kind: string, value: string) =>
    pool.query('INSERT INTO recommendation_identifiers (id, node_id, kind, value_norm, source) VALUES (gen_random_uuid()::text, $1, $2, $3, $4)', [nodeId, kind, value, 'dataset']);
  const rows = async (userId: string) => (await pool.query('SELECT * FROM user_reading_items WHERE user_id = $1 ORDER BY source_key', [userId])).rows;
  const matched = (node: string, over: Record<string, unknown> = {}) => ({ match_state: 'matched' as const, node_id: node, source: 'goodreads' as const, match_method: 'identifier' as const, ...over });
  const unmatchedItem = (title: string, author: string, over: Record<string, unknown> = {}) => ({
    match_state: 'unmatched' as const, source: 'goodreads' as const, title, author, source_key: `tk:${titleAuthorHash(title, author)}`, ...over,
  });
  const imp = (user: string, items: any[], extra: Record<string, unknown> = {}) => svc.importItems(user, { items, ...extra } as any);
  const reasons = (r: { results: { reason?: string }[] }) => r.results.map((x) => x.reason);

  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    appPool = new Pool({ connectionString: url });
    prisma = new PrismaClient({ adapter: new PrismaPg(appPool) });
    svc = new ReadingListService(prisma as any, audit, recs);
    hook = new ReadingListNodeHook(prisma as any, { get: () => svc } as any);
    await pool.query("INSERT INTO roles (name, label) VALUES ('member', 'Member') ON CONFLICT DO NOTHING");
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await appPool?.end().catch(() => undefined);
    await pool?.end();
  });
  beforeEach(async () => {
    await wipe();
    for (const [id, n] of [[A, 'a'], [B, 'b']]) await pool.query("INSERT INTO users (id, email, role_name, updated_at) VALUES ($1, $2, 'member', now())", [id, `${n}@rl-test.local`]);
    await addNode(BOOK1, 'Dragons of Ash');
    await addNode(BOOK2, 'Second Book', { author: 'Jane Roe' });
    await addNode(BOOK3, 'Third Book');
    await addNode(PERSON, 'A Reviewer', { kind: 'reviewer' });
    audit.log.mockClear();
  });

  describe('migration and CHECK constraints', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../../../prisma/migrations/20261228120000_user_reading_items/migration.sql'), 'utf8');
    it('re-running the migration SQL is a no-op', async () => {
      const count = async () => (await pool.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid::regclass::text IN ('user_reading_items','user_reading_profiles')")).rows[0].n;
      const idx = async () => (await pool.query("SELECT count(*)::int AS n FROM pg_indexes WHERE tablename IN ('user_reading_items','user_reading_profiles')")).rows[0].n;
      const [c0, i0] = [await count(), await idx()];
      await pool.query(sql);
      await pool.query(sql);
      expect([await count(), await idx()]).toEqual([c0, i0]);
    });
    const ins = (cols: string, vals: string) => pool.query(`INSERT INTO user_reading_items (id, user_id, ${cols}, source, updated_at) VALUES (gen_random_uuid()::text, '${A}', ${vals}, 'manual', now())`);
    it('the DB refuses a matched row that carries a title, a wrong key, or no node', async () => {
      await expect(ins('node_id, source_key, match_state, title', `'${BOOK1}', 'n:${BOOK1}', 'matched', 'Dragons'`)).rejects.toThrow(/minimized_chk/);
      await expect(ins('node_id, source_key, match_state', `'${BOOK1}', 'n:other', 'matched'`)).rejects.toThrow(/matched_key_chk/);
      await expect(ins('source_key, match_state', "'n:x', 'matched'")).rejects.toThrow(/node_chk/);
      await expect(ins('source_key, match_state', "'gr:1', 'unmatched'")).rejects.toThrow(/unmatched_title_chk/);
      await expect(ins('node_id, source_key, match_state, rating', `'${BOOK1}', 'n:${BOOK1}', 'matched', 3`)).rejects.toThrow(/rating_pair_chk/);
      await expect(ins('node_id, source_key, match_state, rating, rating_source', `'${BOOK1}', 'n:${BOOK1}', 'matched', 9, 'manual'`)).rejects.toThrow(/rating_chk/);
      await expect(ins('source_key, match_state, title', "'gr:1', 'weird', 't'")).rejects.toThrow(/state_chk/);
    });
    it('unique (user, key) and (user, node); NULL node ids never collide', async () => {
      await ins('node_id, source_key, match_state', `'${BOOK1}', 'n:${BOOK1}', 'matched'`);
      await expect(ins('node_id, source_key, match_state', `'${BOOK1}', 'n:${BOOK1}', 'matched'`)).rejects.toThrow(/duplicate key/);
      await ins('source_key, match_state, title', "'gr:1', 'unmatched', 't1'");
      await ins('source_key, match_state, title', "'gr:2', 'unmatched', 't2'");
    });
    it('the node FK restricts deletion of a node that readers hold', async () => {
      await imp(A, [matched(BOOK1)]);
      await expect(pool.query('DELETE FROM recommendation_nodes WHERE id = $1', [BOOK1])).rejects.toThrow(/foreign key/);
    });
  });

  describe('import: source_key rules (D27) and per-item results', () => {
    it('derives n:<uid> for matched items and echoes the stored key', async () => {
      const r = await imp(A, [matched(BOOK1, { rating: 5, read_at: '2023-05-14' })]);
      expect(r.results).toEqual([{ source_key: `n:${BOOK1}`, result: 'created' }]);
      const [row] = await rows(A);
      expect(row).toMatchObject({ source_key: `n:${BOOK1}`, node_id: BOOK1, rating: 5, rating_source: 'import', match_state: 'matched', title: null, source: 'goodreads' });
      expect(row.read_at.toISOString().slice(0, 10)).toBe('2023-05-14');
    });
    it('accepts a client key that equals n:<node_id> and rejects any other', async () => {
      const r = await imp(A, [matched(BOOK1, { source_key: `n:${BOOK1}` }), matched(BOOK2, { source_key: 'n:something-else' })]);
      expect(r.results.map((x) => x.result)).toEqual(['created', 'rejected']);
      expect(reasons(r)).toEqual([undefined, 'invalid']);
    });
    it('rejects: a matched item carrying a title; a malformed unmatched key; a tk: key that is not the recomputed hash; a missing title', async () => {
      await svc.setProfile(A, true);
      const r = await imp(A, [
        matched(BOOK1, { title: 'Leak' }),
        unmatchedItem('Obscure', 'A. Writer', { source_key: 'gr:abc' }),
        unmatchedItem('Obscure', 'A. Writer', { source_key: `tk:${'0'.repeat(64)}` }),
        { match_state: 'unmatched', source: 'goodreads', source_key: 'gr:5' },
        matched(BOOK2, { source_key: undefined, node_id: undefined }),
      ]);
      expect(r.results.map((x) => x.result)).toEqual(Array(5).fill('rejected'));
      expect(reasons(r)).toEqual(Array(5).fill('invalid'));
      expect(await rows(A)).toHaveLength(0);
    });
    it('reports node_missing, not_a_book and merged resolution per item without failing the chunk', async () => {
      await addNode(UUID(50), 'Old Dup', { author: 'X' });
      await pool.query("UPDATE recommendation_nodes SET status = 'merged', merged_into_id = $1 WHERE id = $2", [BOOK1, UUID(50)]);
      const r = await imp(A, [matched(UUID(777)), matched(PERSON), matched(UUID(50), { rating: 4 }), matched(BOOK2)]);
      expect(r.results.map((x) => x.result)).toEqual(['rejected', 'rejected', 'created', 'created']);
      expect(reasons(r)).toEqual(['node_missing', 'not_a_book', undefined, undefined]);
      expect(r.results[2].source_key).toBe(`n:${BOOK1}`); // stored under the survivor
    });
    it('a re-import of identical data returns all unchanged', async () => {
      const items = [matched(BOOK1, { rating: 5 }), matched(BOOK2, { rating: 3, read_at: '2022-01-02' })];
      await imp(A, items);
      const again = await imp(A, items);
      expect(again.totals).toMatchObject({ created: 0, updated: 0, unchanged: 2, rejected: 0 });
    });
    it('duplicates inside one request collapse to one row', async () => {
      const r = await imp(A, [matched(BOOK1, { rating: 3 }), matched(BOOK1, { rating: 5, read_at: '2023-01-01' }), matched(BOOK1, { rating: 5, read_at: '2023-01-01' })]);
      expect(r.results.map((x) => x.result)).toEqual(['created', 'merged', 'unchanged']);
      const rs = await rows(A);
      expect(rs).toHaveLength(1);
      expect(rs[0].rating).toBe(5);
    });
    it('updates last_import_at/source and writes a counts-only audit event', async () => {
      await imp(A, [matched(BOOK1)]);
      const p = (await pool.query('SELECT * FROM user_reading_profiles WHERE user_id = $1', [A])).rows[0];
      expect(p.last_import_source).toBe('goodreads');
      expect(p.last_import_at).toBeTruthy();
      const evt = audit.log.mock.calls.find((c: any[]) => c[0].event_type === 'recommendations.reading_list_imported')[0];
      expect(evt.metadata).toMatchObject({ items: 1, created: 1 });
      expect(JSON.stringify(evt)).not.toMatch(/Dragons/);
    });
  });

  describe('rating rules across imports', () => {
    it('a manual rating survives a re-import; a blank or zero rating clears nothing', async () => {
      await imp(A, [matched(BOOK1, { rating: 2 })]);
      await svc.putItem(A, BOOK1, { rating: 5 });
      const r = await imp(A, [matched(BOOK1, { rating: 1 })]);
      expect(r.results[0].result).toBe('unchanged');
      await imp(A, [matched(BOOK1, { rating: 0 }), matched(BOOK1)]);
      expect((await rows(A))[0]).toMatchObject({ rating: 5, rating_source: 'manual' });
    });
    it('replace_edited_ratings overwrites a manual rating and reports the count', async () => {
      await svc.putItem(A, BOOK1, { rating: 5 });
      await svc.putItem(A, BOOK2, { rating: 4 });
      const r = await imp(A, [matched(BOOK1, { rating: 2 }), matched(BOOK2, { rating: 4 })], { replace_edited_ratings: true });
      expect(r.totals.ratings_replaced).toBe(1);
      expect((await rows(A)).map((x) => [x.rating, x.rating_source])).toEqual([[2, 'import'], [4, 'manual']]);
    });
    it('read_at is only filled when null', async () => {
      await imp(A, [matched(BOOK1, { read_at: '2020-01-01' })]);
      await imp(A, [matched(BOOK1, { read_at: '2024-01-01' })]);
      expect((await rows(A))[0].read_at.toISOString().slice(0, 10)).toBe('2020-01-01');
    });
  });

  describe('privacy: retention', () => {
    it('keep_unmatched=false rejects unmatched items per item (retention_off) and stores nothing', async () => {
      const r = await imp(A, [unmatchedItem('Obscure', 'A. Writer'), matched(BOOK1)]);
      expect(r.results.map((x) => x.result)).toEqual(['rejected', 'created']);
      expect(reasons(r)[0]).toBe('retention_off');
      expect(await rows(A)).toHaveLength(1);
    });
    it('opt-in stores unmatched rows; opting out deletes unmatched and dismissed rows, and matched rows stay', async () => {
      await svc.setProfile(A, true);
      await imp(A, [unmatchedItem('Obscure', 'A. Writer', { rating: 4, identifiers: { isbn: ['9780000000002'] } }), unmatchedItem('Other', 'Z', { match_state: 'dismissed' }), matched(BOOK1)]);
      expect(await rows(A)).toHaveLength(3);
      const off = await svc.setProfile(A, false);
      expect(off.deleted_unmatched).toBe(2);
      const left = await rows(A);
      expect(left).toHaveLength(1);
      expect(left[0].match_state).toBe('matched');
      const on = await svc.setProfile(A, true);
      expect(on.profile.consented_at).toBeTruthy();
      const first = on.profile.consented_at;
      expect((await svc.setProfile(A, true)).profile.consented_at).toBe(first); // idempotent
    });
    it('rows older than 18 months are purged lazily on GET and on import', async () => {
      await svc.setProfile(A, true);
      await imp(A, [unmatchedItem('Old', 'Author'), unmatchedItem('New', 'Author')]);
      await pool.query("UPDATE user_reading_items SET updated_at = now() - interval '19 months' WHERE title = 'Old'");
      const list: any = await svc.getList(A, true);
      expect(list.unmatched.map((u: any) => u.title)).toEqual(['New']);
      await pool.query("UPDATE user_reading_items SET updated_at = now() - interval '19 months' WHERE title = 'New'");
      await imp(A, []);
      expect(await rows(A)).toHaveLength(0);
    });
    it('caps retained unmatched rows at 5,000 (retention_limit), updates of existing rows still work', async () => {
      await svc.setProfile(A, true);
      await pool.query(
        `INSERT INTO user_reading_items (id, user_id, source_key, match_state, title, source, updated_at)
         SELECT gen_random_uuid()::text, $1, 'gr:' || g, 'unmatched', 't' || g, 'goodreads', now() FROM generate_series(1, 5000) g`,
        [A],
      );
      const r = await imp(A, [unmatchedItem('Overflow', 'Author'), { match_state: 'unmatched', source: 'goodreads', source_key: 'gr:7', title: 't7', rating: 4 }]);
      expect(r.results.map((x) => x.result)).toEqual(['rejected', 'updated']);
      expect(reasons(r)[0]).toBe('retention_limit');
    });
    it('replaces_source_key converts the retained row into the matched one (same row, key rewritten, title nulled)', async () => {
      await svc.setProfile(A, true);
      const u = unmatchedItem('Dragons Of Ash!', 'Some Author', { rating: 4 });
      await imp(A, [u]);
      const r = await imp(A, [matched(BOOK1, { match_method: 'fuzzy_confirmed', replaces_source_key: u.source_key })]);
      expect(r.results[0].result).toBe('updated');
      const rs = await rows(A);
      expect(rs).toHaveLength(1);
      expect(rs[0]).toMatchObject({ node_id: BOOK1, source_key: `n:${BOOK1}`, match_state: 'matched', title: null, author: null, identifiers: null, rating: 4, match_method: 'fuzzy_confirmed' });
    });
    it('replaces_source_key merges into an existing matched row and deletes the retained one', async () => {
      await svc.setProfile(A, true);
      const u = unmatchedItem('Dragons Of Ash!', 'Some Author');
      await imp(A, [u, matched(BOOK1, { rating: 3 })]);
      const r = await imp(A, [matched(BOOK1, { match_method: 'fuzzy_confirmed', replaces_source_key: u.source_key })]);
      expect(r.results[0].result).toBe('merged');
      expect(await rows(A)).toHaveLength(1);
    });
    it('a replaces_source_key that does not exist is ignored', async () => {
      const r = await imp(A, [matched(BOOK1, { replaces_source_key: `tk:${'a'.repeat(64)}` })]);
      expect(r.results[0].result).toBe('created');
    });
  });

  describe('single-item routes and archived rules (D26)', () => {
    it('PUT creates a manual item, is idempotent, and a null rating clears both columns', async () => {
      const a = await svc.putItem(A, BOOK1, { rating: 4 });
      expect(a.resolved_node_id).toBe(BOOK1);
      expect(a.item).toMatchObject({ rating: 4, rating_source: 'manual', source: 'manual', match_method: 'manual' });
      await svc.putItem(A, BOOK1, { rating: 4 });
      expect(await rows(A)).toHaveLength(1);
      expect((await svc.putItem(A, BOOK1, { rating: null })).item).toMatchObject({ rating: null, rating_source: null });
      expect((await svc.putItem(A, BOOK1, {})).item).toMatchObject({ rating: null }); // omitted keys unchanged, item kept
    });
    it('PUT rejects a non-book, an unknown node and a bad date', async () => {
      await expect(svc.putItem(A, PERSON, {})).rejects.toMatchObject({ response: { code: 'not_a_book' } });
      await expect(svc.putItem(A, UUID(999), {})).rejects.toMatchObject({ response: { code: 'item_not_found' } });
      await expect(svc.putItem(A, BOOK1, { read_at: '2023-02-31' })).rejects.toMatchObject({ response: { code: 'invalid' } });
    });
    it('an archived book: kept with its name, re-rateable, removable; never newly markable', async () => {
      await imp(A, [matched(BOOK3, { rating: 4 })]);
      await pool.query("UPDATE recommendation_nodes SET status = 'archived', archived_in_wave = 5 WHERE id = $1", [BOOK3]);
      const list: any = await svc.getList(A, false);
      expect(list.items[0].node).toMatchObject({ name: 'Third Book', status: 'archived', archived_in_wave: 5 });
      expect(list.counts).toMatchObject({ matched: 0, archived: 1 });
      expect((await svc.putItem(A, BOOK3, { rating: 2 })).item.node!.status).toBe('archived');
      await expect(svc.putItem(B, BOOK3, { rating: 2 })).rejects.toMatchObject({ response: { code: 'node_changed', status: 'archived', archived_in_wave: 5, has_item: false } });
      const imp2 = await imp(B, [matched(BOOK3)]);
      expect(reasons(imp2)).toEqual(['node_changed']);
      await svc.deleteItem(A, list.items[0].id);
      expect(await rows(A)).toHaveLength(0);
    });
    it('a merged node resolves to the survivor in PUT and GET', async () => {
      await addNode(UUID(60), 'Dup Book');
      await pool.query("UPDATE recommendation_nodes SET status = 'merged', merged_into_id = $1 WHERE id = $2", [BOOK2, UUID(60)]);
      const r = await svc.putItem(A, UUID(60), { rating: 3 });
      expect(r.resolved_node_id).toBe(BOOK2);
      expect(r.item.node).toMatchObject({ id: BOOK2, name: 'Second Book' });
    });
  });

  describe('IDOR', () => {
    it("user A cannot delete B's item or see it", async () => {
      await imp(B, [matched(BOOK1, { rating: 5 })]);
      const bItem = (await rows(B))[0];
      await expect(svc.deleteItem(A, bItem.id)).rejects.toMatchObject({ response: { code: 'item_not_found' } });
      expect(await rows(B)).toHaveLength(1);
      expect(((await svc.getList(A, true)) as any).items).toHaveLength(0);
      expect((await svc.getSummary(A)).total).toBe(0);
      // A's PUT creates A's own row and never touches B's.
      await svc.putItem(A, BOOK1, { rating: 1 });
      expect((await rows(B))[0].rating).toBe(5);
    });
  });

  describe('merge hook (9.1 repoint order)', () => {
    const doMerge = (survivor: string, loser: string) => prisma.$transaction((tx) => mergeNodes(tx as any, survivor, loser, [hook]), { timeout: 30_000 });
    it('handles collision and non-collision users without violating either unique index, and a re-run is a no-op', async () => {
      const C = UUID(103);
      const D = UUID(104);
      for (const [id, n] of [[C, 'c'], [D, 'd']]) await pool.query("INSERT INTO users (id, email, role_name, updated_at) VALUES ($1, $2, 'member', now())", [id, `${n}@rl-test.local`]);
      // A: both (collision, loser manual 2 vs survivor import 5) -> manual wins; later read_at
      await imp(A, [matched(BOOK1, { rating: 5, read_at: '2020-01-01' }), matched(BOOK2, { rating: 4 })]);
      await svc.putItem(A, BOOK2, { rating: 2 });
      await svc.putItem(A, BOOK2, { read_at: '2024-04-04' });
      // B: only the loser (non-collision)
      await imp(B, [matched(BOOK2, { rating: 3 })]);
      // C: only the survivor
      await imp(C, [matched(BOOK1, { rating: 1 })]);
      // D: both, neither manual -> higher rating
      await imp(D, [matched(BOOK1, { rating: 3 }), matched(BOOK2, { rating: 5 })]);

      expect((await hook.countReaders([BOOK1, BOOK2, BOOK3])).get(BOOK2)).toBe(3);
      const res = await doMerge(BOOK1, BOOK2);
      expect(res.loser_id).toBe(BOOK2);

      const a = (await rows(A)).filter((r) => r.node_id === BOOK1);
      expect(await rows(A)).toHaveLength(1);
      expect(a[0]).toMatchObject({ source_key: `n:${BOOK1}`, rating: 2, rating_source: 'manual' });
      expect(a[0].read_at.toISOString().slice(0, 10)).toBe('2024-04-04');
      expect(await rows(B)).toEqual([expect.objectContaining({ node_id: BOOK1, source_key: `n:${BOOK1}`, rating: 3 })]);
      expect((await rows(C))[0]).toMatchObject({ node_id: BOOK1, rating: 1 });
      expect((await rows(D)).filter((r) => r.node_id === BOOK1)[0]).toMatchObject({ rating: 5, rating_source: 'import' });
      expect(await pool.query("SELECT count(*)::int AS n FROM user_reading_items WHERE node_id = $1", [BOOK2])).toMatchObject({ rows: [{ n: 0 }] });
      // the GET shows the survivor
      expect(((await svc.getList(B, false)) as any).items[0].node).toMatchObject({ id: BOOK1, name: 'Dragons of Ash' });
      // re-run of the hook alone is a no-op
      const before = JSON.stringify([await rows(A), await rows(B), await rows(C), await rows(D)]);
      await prisma.$transaction((tx) => hook.repointOnMerge(tx, BOOK2, BOOK1));
      expect(JSON.stringify([await rows(A), await rows(B), await rows(C), await rows(D)])).toBe(before);
    });
    it('repoints in batches of 500 (more than one batch)', async () => {
      const ids = Array.from({ length: 1100 }, (_, i) => UUID(10_000 + i));
      await pool.query(`INSERT INTO users (id, email, role_name, updated_at) SELECT x, x || '@rl-test.local', 'member', now() FROM unnest($1::text[]) x`, [ids]);
      await pool.query(
        `INSERT INTO user_reading_items (id, user_id, node_id, source_key, match_state, source, updated_at)
         SELECT gen_random_uuid()::text, x, $2, 'n:' || $2, 'matched', 'manual', now() FROM unnest($1::text[]) x`,
        [ids, BOOK2],
      );
      await pool.query(
        `INSERT INTO user_reading_items (id, user_id, node_id, source_key, match_state, source, updated_at)
         SELECT gen_random_uuid()::text, x, $2, 'n:' || $2, 'matched', 'manual', now() FROM unnest($1::text[]) x WHERE right(x, 1) IN ('0','1','2')`,
        [ids, BOOK1],
      );
      await doMerge(BOOK1, BOOK2);
      expect((await pool.query('SELECT count(*)::int AS n FROM user_reading_items WHERE node_id = $1', [BOOK1])).rows[0].n).toBe(1100);
      expect((await pool.query('SELECT count(*)::int AS n FROM user_reading_items WHERE node_id = $1', [BOOK2])).rows[0].n).toBe(0);
    });
  });

  describe('publish housekeeping (rematch and sweep)', () => {
    it('rematches retained rows of opted-in users by identifier, then match_key; never fuzzy; sweeps expired rows', async () => {
      await addIdent(BOOK1, 'isbn', '9780756404741');
      await svc.setProfile(A, true);
      await imp(A, [
        unmatchedItem('Some Different Title', 'Nobody', { source_key: 'gr:42', identifiers: { isbn: ['9780756404741'] } }),
        unmatchedItem('Second Book', 'Jane Roe', { rating: 4 }),
        unmatchedItem('Third Bok', 'Some Author'), // typo: fuzzy, must NOT match
        unmatchedItem('Ancient', 'Author'),
      ]);
      await pool.query("UPDATE user_reading_items SET updated_at = now() - interval '20 months' WHERE title = 'Ancient'");
      // B has not opted in: even a retained-looking row (inserted directly) is left alone
      await pool.query("INSERT INTO user_reading_items (id, user_id, source_key, match_state, title, source, updated_at) VALUES (gen_random_uuid()::text, $1, 'gr:9', 'unmatched', 'Second Book', 'goodreads', now())", [B]);
      const out = await svc.housekeeping();
      expect(out).toEqual({ swept: 1, rematched: 2 });
      const rs = await rows(A);
      expect(rs.filter((r) => r.match_state === 'matched').map((r) => r.node_id).sort()).toEqual([BOOK1, BOOK2].sort());
      expect(rs.filter((r) => r.match_state === 'unmatched').map((r) => r.title)).toEqual(['Third Bok']);
      expect((await rows(B))[0].match_state).toBe('unmatched');
      expect(rs.find((r) => r.node_id === BOOK2)).toMatchObject({ rating: 4, title: null, match_method: 'title_author' });
    });
  });

  describe('purge', () => {
    it('DELETE all removes items and the profile, and requires confirm', async () => {
      await svc.setProfile(A, true);
      await imp(A, [matched(BOOK1), unmatchedItem('Obscure', 'W')]);
      await expect(svc.purge(A, false)).rejects.toMatchObject({ response: { code: 'confirmation_required' } });
      expect(await svc.purge(A, true)).toEqual({ deleted_items: 2 });
      expect(await rows(A)).toHaveLength(0);
      expect((await pool.query('SELECT 1 FROM user_reading_profiles WHERE user_id = $1', [A])).rowCount).toBe(0);
      expect(audit.log.mock.calls.some((c: any[]) => c[0].event_type === 'recommendations.reading_list_purged')).toBe(true);
    });
    it('deleting the account (soft delete) leaves zero reading rows, and does not touch other users', async () => {
      const hash = await bcrypt.hash('Passw0rd!x', 4);
      await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, A]);
      await svc.setProfile(A, true);
      await imp(A, [matched(BOOK1), unmatchedItem('Obscure', 'W')]);
      await imp(B, [matched(BOOK1)]);
      const auth: any = Object.create(AuthService.prototype);
      auth.prisma = prisma;
      await auth.deleteAccount(A, 'Passw0rd!x');
      expect(await rows(A)).toHaveLength(0);
      expect((await pool.query('SELECT 1 FROM user_reading_profiles WHERE user_id = $1', [A])).rowCount).toBe(0);
      expect((await pool.query('SELECT deleted_at FROM users WHERE id = $1', [A])).rows[0].deleted_at).toBeTruthy();
      expect(await rows(B)).toHaveLength(1);
    });
  });

  describe('"This is me" self node', () => {
    const PERSON2 = UUID(10);
    const AUTHOR = UUID(11);
    const BOOK5 = UUID(5);
    const migration = fs.readFileSync(path.join(__dirname, '../../../prisma/migrations/20261228160000_user_reading_profile_self_node/migration.sql'), 'utf8');
    const fail = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e: any) {
        return { status: e.getStatus(), code: e.getResponse().code };
      }
      throw new Error('expected a rejection');
    };
    const unmarked = async (u: string) => ((await svc.getList(u, false)) as any).unmarked_self_books.map((b: any) => b.id).sort();
    const profileRow = async (u: string) => (await pool.query('SELECT * FROM user_reading_profiles WHERE user_id = $1', [u])).rows[0];

    beforeEach(async () => {
      await addNode(PERSON2, 'Other Reviewer', { kind: 'reviewer' });
      await addNode(AUTHOR, 'An Author', { kind: 'author' });
      await addNode(BOOK4, 'Archived Book', { status: 'archived', archived_in_wave: 2 });
      await addEdge(PERSON, BOOK1);
      await addEdge(PERSON, BOOK2, { relation: 'recommends', edge_type: 'explicit-recommendation' });
      await addEdge(PERSON, BOOK3, { relation: 'co-publishes', edge_type: 'authorship' }); // written, not read: never offered
      await addEdge(PERSON, BOOK4); // archived book: never offered
    });

    it('the migration SQL re-runs as a no-op', async () => {
      const cols = async () => (await pool.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'user_reading_profiles'")).rows[0].n;
      const cons = async () => (await pool.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'user_reading_profiles'::regclass")).rows[0].n;
      const idx = async () => (await pool.query("SELECT count(*)::int AS n FROM pg_indexes WHERE tablename = 'user_reading_profiles'")).rows[0].n;
      const before = [await cols(), await cons(), await idx()];
      await pool.query(migration);
      await pool.query(migration);
      expect([await cols(), await cons(), await idx()]).toEqual(before);
    });

    it('links a reviewer or an author; refuses a book (400), a missing node (404) and an archived node (409)', async () => {
      expect(((await svc.setSelfNode(A, PERSON)) as any).self_node).toMatchObject({ id: PERSON, kind: 'reviewer', status: 'active', name: 'A Reviewer' });
      expect(((await svc.setSelfNode(A, AUTHOR)) as any).self_node).toMatchObject({ id: AUTHOR, kind: 'author' });
      expect(await fail(svc.setSelfNode(A, BOOK1))).toEqual({ status: 400, code: 'not_a_person' });
      expect(await fail(svc.setSelfNode(A, UUID(999)))).toEqual({ status: 404, code: 'node_not_found' });
      await pool.query("UPDATE recommendation_nodes SET status = 'archived', archived_in_wave = 2 WHERE id = $1", [PERSON2]);
      expect(await fail(svc.setSelfNode(A, PERSON2))).toEqual({ status: 409, code: 'node_changed' });
      expect((await profileRow(A)).self_node_id).toBe(AUTHOR); // the failed attempts changed nothing
    });

    it('a merged node id resolves to its survivor (the same convention as putItem)', async () => {
      await pool.query("UPDATE recommendation_nodes SET status = 'merged', merged_into_id = $2 WHERE id = $1", [PERSON2, PERSON]);
      expect(((await svc.setSelfNode(A, PERSON2)) as any).self_node.id).toBe(PERSON);
    });

    it('two users link the same node independently', async () => {
      await svc.setSelfNode(A, PERSON);
      await svc.setSelfNode(B, PERSON);
      await svc.markSelfBooksRead(A);
      expect(await unmarked(A)).toEqual([]);
      expect(await unmarked(B)).toEqual([BOOK1, BOOK2].sort());
      await svc.setSelfNode(A, null);
      expect(((await svc.getList(B, false)) as any).self_node.id).toBe(PERSON);
      expect((await svc.getList(A, false) as any).self_node).toBeNull();
    });

    it('offers only active endorsement edges to active books, minus the ones already listed; authorship is never offered', async () => {
      await addNode(BOOK5, 'Retired Edge Book');
      await addEdge(PERSON, BOOK5, { status: 'retired' });
      await svc.setSelfNode(A, PERSON);
      expect(await unmarked(A)).toEqual([BOOK1, BOOK2].sort());
      await imp(A, [matched(BOOK1, { rating: 2 })]);
      expect(await unmarked(A)).toEqual([BOOK2]);
    });

    it('mark-read seeds as read without touching existing rows or ratings; "Not read" on a seeded book works normally', async () => {
      await imp(A, [matched(BOOK1, { rating: 5, read_at: '2022-02-02' })]);
      await svc.setSelfNode(A, PERSON);
      const r: any = await svc.markSelfBooksRead(A);
      expect(r).toMatchObject({ created: 1, already_present: 1, rejected: 0, unmarked_self_books: [] });
      const [b1, b2] = await rows(A);
      expect(b1).toMatchObject({ node_id: BOOK1, rating: 5, rating_source: 'import', source: 'goodreads' });
      expect(b2).toMatchObject({ node_id: BOOK2, rating: null, rating_source: null, source: 'manual', match_method: 'manual', match_state: 'matched', status: 'read' });
      // normal behaviour afterwards: rate it, then take it away; it is offered again (not dismissed)
      await svc.putItem(A, BOOK2, { rating: 3 });
      await svc.deleteItem(A, b2.id);
      expect(await unmarked(A)).toEqual([BOOK2]);
    });

    it('explicit ids: only books actually linked from the node are seeded (a written book, an unrelated book or a stranger id is rejected)', async () => {
      await svc.setSelfNode(A, PERSON);
      const r: any = await svc.markSelfBooksRead(A, [BOOK2, BOOK3, BOOK4, UUID(998), BOOK2]);
      expect(r).toMatchObject({ created: 1, rejected: 3 });
      expect((await rows(A)).map((x) => x.node_id)).toEqual([BOOK2]);
    });

    it('is safe under concurrency: parallel mark-read calls create each row once and never error', async () => {
      await svc.setSelfNode(A, PERSON);
      const out: any[] = await Promise.all([svc.markSelfBooksRead(A), svc.markSelfBooksRead(A), svc.markSelfBooksRead(A)]);
      expect(out.reduce((n, x) => n + x.created, 0)).toBe(2);
      expect(await rows(A)).toHaveLength(2);
    });

    it('mark-read and dismiss need a link (409)', async () => {
      expect(await fail(svc.markSelfBooksRead(A))).toEqual({ status: 409, code: 'no_self_node' });
      expect(await fail(svc.dismissSelfBooks(A))).toEqual({ status: 409, code: 'no_self_node' });
    });

    it('unlinking clears the link but keeps every reading-list row, and linking leaves the other profile fields alone', async () => {
      await svc.setProfile(A, true);
      await imp(A, [matched(BOOK1, { rating: 4 })]);
      const before = await profileRow(A);
      await svc.setSelfNode(A, PERSON);
      await svc.markSelfBooksRead(A);
      const linked = await profileRow(A);
      expect(linked).toMatchObject({ self_node_id: PERSON, keep_unmatched: true });
      expect(linked.consented_at).toEqual(before.consented_at);
      expect(linked.last_import_at).toEqual(before.last_import_at);
      await svc.setSelfNode(A, null);
      expect(await profileRow(A)).toMatchObject({ self_node_id: null, keep_unmatched: true });
      expect(await rows(A)).toHaveLength(2);
      // unlinking a user who never had a profile is harmless
      await svc.setSelfNode(B, null);
      expect(await profileRow(B)).toBeUndefined();
    });

    it('switching A to B updates the offered books at once and starts the dismissal clean', async () => {
      await addEdge(PERSON2, BOOK3); // a different node, a different set
      await svc.setSelfNode(A, PERSON);
      await svc.dismissSelfBooks(A);
      expect(await unmarked(A)).toEqual([]);
      const s: any = await svc.setSelfNode(A, PERSON2);
      expect(s.self_node.id).toBe(PERSON2);
      expect(s.unmarked_self_books.map((b: any) => b.id)).toEqual([BOOK3]);
      expect((await profileRow(A)).self_node_dismissed_ids).toEqual([]);
    });

    it('"Not now" persists across reloads, and books added by a later wave still surface; re-linking the same node keeps it', async () => {
      await svc.setSelfNode(A, PERSON);
      await svc.dismissSelfBooks(A);
      expect(await unmarked(A)).toEqual([]);
      expect(await unmarked(A)).toEqual([]); // "reload"
      await addNode(BOOK5, 'Wave Three Book');
      await addEdge(PERSON, BOOK5);
      expect(await unmarked(A)).toEqual([BOOK5]);
      await svc.setSelfNode(A, PERSON); // same node again
      expect(await unmarked(A)).toEqual([BOOK5]);
      // a no-ids mark-read honours the dismissal; explicit ids can still pick a dismissed book
      expect(((await svc.markSelfBooksRead(A)) as any).created).toBe(1);
      expect(((await svc.markSelfBooksRead(A, [BOOK1])) as any).created).toBe(1);
    });

    it('merging the linked node re-points links to the survivor, with dismissals following a merged book', async () => {
      await svc.setSelfNode(A, PERSON2);
      await svc.setSelfNode(B, PERSON);
      await addEdge(PERSON, BOOK1);
      await svc.dismissSelfBooks(B);
      await pool.query('UPDATE user_reading_profiles SET self_node_dismissed_ids = $2 WHERE user_id = $1', [B, [BOOK1, BOOK2]]);
      await prisma.$transaction((tx) => mergeNodes(tx as any, PERSON, PERSON2, [hook]), { timeout: 30_000 });
      expect((await profileRow(A)).self_node_id).toBe(PERSON);
      expect((await profileRow(B)).self_node_id).toBe(PERSON);
      const l: any = await svc.getList(A, false);
      expect(l.self_node.id).toBe(PERSON);
      // a merged BOOK: B's dismissed id follows the survivor
      await addNode(BOOK5, 'Duplicate of Book 1');
      await pool.query('UPDATE user_reading_profiles SET self_node_dismissed_ids = $2 WHERE user_id = $1', [B, [BOOK5]]);
      await prisma.$transaction((tx) => mergeNodes(tx as any, BOOK1, BOOK5, [hook]), { timeout: 30_000 });
      expect((await profileRow(B)).self_node_dismissed_ids).toEqual([BOOK1]);
    });

    it('a linked node that is archived later is "linked but inactive": shown, nothing offered, mark-read refused, Unlink works', async () => {
      await svc.setSelfNode(A, PERSON);
      await pool.query("UPDATE recommendation_nodes SET status = 'archived', archived_in_wave = 3 WHERE id = $1", [PERSON]);
      const l: any = await svc.getList(A, false);
      expect(l.self_node).toMatchObject({ id: PERSON, status: 'archived' });
      expect(l.unmarked_self_books).toEqual([]);
      expect(await fail(svc.markSelfBooksRead(A))).toEqual({ status: 409, code: 'node_changed' });
      expect(((await svc.dismissSelfBooks(A)) as any).unmarked_self_books).toEqual([]);
      expect(((await svc.setSelfNode(A, null)) as any).self_node).toBeNull();
    });

    it('deleting the node row nulls the link (ON DELETE SET NULL); an author node can be linked and seeds only its endorsements', async () => {
      await addNode(UUID(12), 'Lonely Reviewer', { kind: 'reviewer' });
      await svc.setSelfNode(B, UUID(12));
      await pool.query('DELETE FROM recommendation_nodes WHERE id = $1', [UUID(12)]);
      expect((await profileRow(B)).self_node_id).toBeNull();
      await addEdge(AUTHOR, BOOK1, { relation: 'recommends', edge_type: 'explicit-recommendation' });
      await addEdge(AUTHOR, BOOK2, { relation: 'co-publishes', edge_type: 'authorship' });
      await svc.setSelfNode(B, AUTHOR);
      expect(await unmarked(B)).toEqual([BOOK1]);
    });

    it('purging the reading list also removes the link (it is part of the profile)', async () => {
      await svc.setSelfNode(A, PERSON);
      await svc.purge(A, true);
      expect((await svc.getList(A, false) as any).self_node).toBeNull();
    });
  });

  describe('GET list and summary', () => {
    it('returns the documented shape with counts, profile and the recommendations path', async () => {
      await imp(A, [matched(BOOK1, { rating: 5 }), matched(BOOK2)]);
      const l: any = await svc.getList(A, false);
      expect(l.counts).toEqual({ matched: 2, archived: 0, unmatched: 0 });
      expect(l.recommendations_path).toBe('/recommendations');
      expect(l.unmatched).toBeUndefined();
      expect(l.items[0]).toEqual(expect.objectContaining({ id: expect.any(String), node: expect.objectContaining({ id: expect.any(String), slug: expect.any(String), name: expect.any(String), author: expect.any(String), status: 'active' }) }));
      expect(await svc.getSummary(A)).toMatchObject({ enabled: true, total: 2, archived: 0, recommendations_path: '/recommendations' });
    });
  });
});
