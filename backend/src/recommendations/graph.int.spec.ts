/**
 * Integration tests against a REAL Postgres (Phase 32 PR 0). They are skipped unless RECS_TEST_DATABASE_URL is set,
 * and they refuse to run against anything but the throwaway container on 127.0.0.1:55432 (never Neon, never a
 * shared database): they delete every recommendation_* row before each test.
 *
 *   docker run -d --name cb-recs-pr0-pg -e POSTGRES_PASSWORD=throwaway -e POSTGRES_DB=recs_pr0 -p 127.0.0.1:55432:5432 postgres:17-alpine
 *   (apply migrations with prisma migrate deploy against that URL)
 *   RECS_TEST_DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55432/recs_pr0 npx jest src/recommendations/graph.int.spec.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { addPublished, addRow, codeOf, harnessWith, rejectsWith, sleep } from './__testing__/harness';
import { ds, edge, node } from './__testing__/builders';
import { lockGraph } from './identity/db-state';

const url = process.env.RECS_TEST_DATABASE_URL;
const safe = !!url && /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost):55432\/[a-z0-9_]+$/i.test(url) && !/neon\.tech/i.test(url);
if (url && !safe) throw new Error('RECS_TEST_DATABASE_URL must be the throwaway postgres on 127.0.0.1:55432 (and never neon.tech)');
const suite = safe ? describe : describe.skip;

const base = () =>
  ds({
    wave: 1,
    seeds: ['rev-z', 'rev-a'],
    nodes: [
      node('rev-a', 'reviewer'),
      node('rev-z', 'reviewer'),
      node('auth-b', 'author'),
      node('book-c', 'book', { identifiers: [{ kind: 'isbn', value: '0756404746' }], aliases: ['Book C Alt'], tone: 'warm', public_note: 'n' }),
      node('book-d'),
    ],
    edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-z', 'book-d')],
    shortlist: [{ reader_type: 'Grimdark', blurb: 'dark', items: [{ node_id: 'book-c', why: 'w', quote: 'q' }] }],
  });

suite('graph on a real Postgres', () => {
  jest.setTimeout(60_000);
  let pool: Pool;
  let appPool: Pool;
  let prisma: PrismaClient;

  const TABLES = [
    'recommendation_shortlist_items', 'recommendation_shortlist_groups', 'recommendation_edges', 'recommendation_identifiers',
    'recommendation_node_slug_aliases', 'recommendation_published_graph', 'recommendation_suggestions',
  ];
  const wipe = async () => {
    for (const t of TABLES) await pool.query(`DELETE FROM "${t}"`);
    await pool.query('UPDATE "recommendation_nodes" SET merged_into_id = NULL, status = \'active\'');
    await pool.query('DELETE FROM "recommendation_nodes"');
    await pool.query('DELETE FROM "recommendation_datasets"');
    await pool.query("INSERT INTO \"recommendation_graph_state\" (key, revision, last_publish_revision) VALUES ('graph', 0, 0) ON CONFLICT (key) DO NOTHING");
    await pool.query("UPDATE \"recommendation_graph_state\" SET revision = 0, last_publish_revision = 0, last_dataset_id = NULL");
    await pool.query("DELETE FROM \"audit_logs\" WHERE event_type LIKE 'recommendations.%'").catch(() => undefined);
  };
  const dump = async () => {
    const out: Record<string, unknown> = {};
    for (const t of [...TABLES, 'recommendation_nodes', 'recommendation_datasets']) out[t] = (await pool.query(`SELECT * FROM "${t}" ORDER BY 1`)).rows;
    return JSON.stringify(out);
  };
  const live = async () => {
    const out: Record<string, unknown> = {};
    for (const t of [...TABLES, 'recommendation_nodes']) out[t] = (await pool.query(`SELECT * FROM "${t}" ORDER BY 1`)).rows;
    return JSON.stringify(out);
  };
  const boot = (source: 'dataset' | 'tables' = 'dataset') => {
    const h = harnessWith(prisma as any, source);
    return h;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    appPool = new Pool({ connectionString: url });
    prisma = new PrismaClient({ adapter: new PrismaPg(appPool) });
    await pool.query('SELECT 1');
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await appPool?.end().catch(() => undefined);
    await pool?.end();
  });
  beforeEach(wipe);

  describe('migration', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../../prisma/migrations/20261227100000_recommendation_graph_tables/migration.sql'), 'utf8');
    it('re-running the migration SQL is a no-op', async () => {
      const before = (await pool.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid::regclass::text LIKE 'recommendation_%'")).rows[0].n;
      await pool.query(sql);
      await pool.query(sql);
      const after = (await pool.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid::regclass::text LIKE 'recommendation_%'")).rows[0].n;
      expect(after).toBe(before);
    });

    it('the dataset-versioning migration is additive, idempotent and seeds exactly one state row', async () => {
      const vsql = fs.readFileSync(path.join(__dirname, '../../prisma/migrations/20261228100000_recommendation_dataset_versioning/migration.sql'), 'utf8');
      await pool.query(vsql);
      await pool.query(vsql);
      expect((await pool.query('SELECT count(*)::int AS n FROM recommendation_graph_state')).rows[0].n).toBe(1);
      const cols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'recommendation_datasets'")).rows.map((r) => r.column_name);
      expect(cols).toEqual(expect.arrayContaining(['label', 'content_hash', 'base_revision', 'base_dataset_id', 'supersedes_id', 'published_revision', 'summary', 'client_run_id']));
    });

    it('the DB itself enforces the CHECKs and unique keys', async () => {
      const row = (id: string, kind: string, status: string) =>
        `INSERT INTO recommendation_nodes (id, slug, kind, name, match_key, first_wave, last_wave, updated_at, status) VALUES ('${id}', '${id}', '${kind}', 'n', 'k', 1, 1, now(), '${status}')`;
      await expect(pool.query(row('a', 'cat', 'active'))).rejects.toThrow(/kind_chk/);
      await expect(pool.query(row('b', 'book', 'weird'))).rejects.toThrow(/status_chk/);
      await expect(pool.query(row('c', 'book', 'merged'))).rejects.toThrow(/merge_chk/); // merged without merged_into_id
      await pool.query(row('d', 'book', 'active'));
      await expect(pool.query(row('d', 'book', 'active'))).rejects.toThrow(/duplicate key/);
      await expect(pool.query("INSERT INTO recommendation_node_slug_aliases (slug, node_id) VALUES ('x', 'missing')")).rejects.toThrow(/foreign key/);
      await expect(pool.query("DELETE FROM recommendation_nodes WHERE id = 'd'")).resolves.toBeDefined();
    });
  });

  describe('apply, verify, rehearse on real tables', () => {
    it('backfill is idempotent, verify is green, and the read model matches', async () => {
      const h = boot();
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const graphTables = async () => JSON.stringify((await Promise.all(['recommendation_nodes', 'recommendation_edges', 'recommendation_identifiers', 'recommendation_node_slug_aliases', 'recommendation_shortlist_groups', 'recommendation_shortlist_items'].map((t) => pool.query(`SELECT * FROM "${t}" ORDER BY 1`)))).map((r) => r.rows));
      const first = await graphTables();
      const second: any = await h.admin.backfill(true, 'u');
      expect(Object.values(second.import_report.counts).reduce((a: number, b: any) => a + b, 0)).toBe(0);
      expect(await graphTables()).toBe(first);
      const v: any = await h.admin.verify();
      expect(v).toMatchObject({ ok: true, second_apply_changes: 0, payload_checksum: { equal: true } });
      expect(v.counts).toMatchObject({ nodes_active: 5, edges_active: 3, seeds: 2, shortlist_items: 1 });
    });

    it('a rehearsal leaves every table, the read model and the public bytes untouched', async () => {
      const h = boot();
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const draft: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-z', 'rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-d' ? { ...n, public_note: 'edited' } : n)), edges: base().edges, shortlist: base().shortlist }), 'u');
      await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
      const before = await live();
      const bytes = JSON.stringify(await h.service.getPublicGraph());
      const res: any = await h.admin.rehearse(draft.id, 'u');
      expect(res.rehearsal.roundtrip_equal).toBe(true);
      expect(res.rehearsal.counts.updated).toBe(1);
      expect(await live()).toBe(before);
      expect(JSON.stringify(await h.service.getPublicGraph())).toBe(bytes);
    });

    it('a blocked tables-mode publish and a real transaction timeout (P2028) write nothing', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const big = ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), ...Array.from({ length: 300 }, (_, i) => node(`bulk-${i}`))], edges: Array.from({ length: 300 }, (_, i) => edge(`be-${i}`, 'rev-a', `bulk-${i}`)) });
      const draft = await addRow(h, big);
      await h.admin.resolve(draft.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
      const before = await dump();
      h.engine.txTimeoutMs = 1;
      const err = await rejectsWith(h.service.publish(draft.id, 'u'));
      h.engine.txTimeoutMs = 60_000;
      expect(err.getStatus()).toBe(503);
      expect(codeOf(err)).toBe('publish_timeout');
      expect(await dump()).toBe(before);
      // and it is safe to retry
      expect(((await h.service.publish(draft.id, 'u')) as any).table_apply).toBe('ok');
    });
  });

  describe('concurrency: the transaction-scoped advisory lock serialises every writer', () => {
    const holdLock = async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const holder = prisma.$transaction(async (tx) => {
        await lockGraph(tx as any);
        await gate;
      }, { timeout: 30_000 });
      await sleep(150);
      return { release, holder };
    };
    const blockedUntilReleased = async (start: () => Promise<unknown>) => {
      const { release, holder } = await holdLock();
      let done = false;
      const op = start().then(() => (done = true));
      await sleep(500);
      expect(done).toBe(false); // still waiting behind the held lock
      release();
      await holder;
      await op;
      expect(done).toBe(true);
    };

    it('identical concurrent draft uploads yield exactly one open draft; a graph publish in flight does not stall them', async () => {
      const h = boot();
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const next = () => ds({ wave: 2, seeds: ['rev-a'], nodes: [...base().nodes, node('book-n')], edges: base().edges });
      const { release, holder } = await holdLock(); // the graph lock is held: draft creation uses its own lock
      const results: any[] = await Promise.all(Array.from({ length: 6 }, () => h.service.createDraft(next(), 'u')));
      release();
      await holder;
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      expect(results.filter((r) => !r.deduplicated)).toHaveLength(1);
      expect(await prisma.recommendationDataset.count({ where: { status: 'draft' } })).toBe(1);
    });

    it('a Backstage merge waits for a publish in flight', async () => {
      const h = boot();
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const [{ id: survivor }, { id: loser }] = await Promise.all(['book-c', 'book-d'].map((slug) => prisma.recommendationNode.findUniqueOrThrow({ where: { slug } })));
      await blockedUntilReleased(() => h.admin.merge(survivor, { loser_id: loser, acknowledge: true }, 'u'));
      expect((await prisma.recommendationNode.findUniqueOrThrow({ where: { id: loser } })).status).toBe('merged');
    });

    it('a rehearsal waits for a publish in flight, and a publish waits for a rehearsal', async () => {
      const h = boot();
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const draft: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-z', 'rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-d' ? { ...n, public_note: 'edited' } : n)), edges: base().edges, shortlist: base().shortlist }), 'u');
      await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
      await blockedUntilReleased(() => h.admin.rehearse(draft.id, 'u'));
      await blockedUntilReleased(() => h.service.publish(draft.id, 'u'));
    });

    it('two concurrent publishes serialise: no deadlock, no unique violation, one published dataset', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const mk = (wave: number, note: string) => ds({ wave, seeds: ['rev-z', 'rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-d' ? { ...n, public_note: note } : n)), edges: base().edges, shortlist: base().shortlist });
      const a = await addRow(h, mk(2, 'from a'));
      const b = await addRow(h, mk(3, 'from b'));
      const results = await Promise.allSettled([h.service.publish(a.id, 'u'), h.service.publish(b.id, 'u')]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const published = await prisma.recommendationDataset.findMany({ where: { status: 'published' } });
      expect(published).toHaveLength(1);
      const v: any = await h.admin.verify();
      expect(v.ok).toBe(true);
      expect(v.payload_checksum.equal).toBe(true);
    });
  });
  describe('dataset versioning on real tables', () => {
    const plus = (wave: number, slug: string) =>
      ds({ wave, seeds: ['rev-z', 'rev-a'], nodes: [...base().nodes, node(slug)], edges: [...base().edges, edge(`x-${slug}`, 'rev-a', slug)], shortlist: base().shortlist });
    const stateRow = async () => (await pool.query('SELECT * FROM recommendation_graph_state')).rows[0];

    it('assigns the wave and revision at publish, stamps the server wave and records published_revision', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const r0 = (await stateRow()).revision;
      const d: any = await h.service.createDraft(plus(9, 'book-e'), 'u', { base_revision: r0 });
      const res: any = await h.service.publish(d.id, 'u');
      expect(res).toMatchObject({ wave: 2, published_revision: r0 + 1 });
      const row = await prisma.recommendationDataset.findUniqueOrThrow({ where: { id: d.id } });
      expect(row).toMatchObject({ wave: 2, label: 'wave 9', published_revision: r0 + 1, status: 'published' });
      expect(await prisma.recommendationNode.findUniqueOrThrow({ where: { slug: 'book-e' } })).toMatchObject({ first_wave: 2, last_wave: 2 });
      expect(await stateRow()).toMatchObject({ revision: r0 + 1, last_publish_revision: r0 + 1, last_dataset_id: d.id });
      const v: any = await h.admin.verify();
      expect(v.ok).toBe(true);
    });

    it('two drafts built on the same base race to publish: exactly one wins, the other is hard-blocked stale_base', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const r0 = (await stateRow()).revision;
      const a: any = await h.service.createDraft(plus(2, 'book-e'), 'u', { base_revision: r0 });
      const b: any = await h.service.createDraft(plus(2, 'book-f'), 'u', { base_revision: r0 });
      const results = await Promise.allSettled([h.service.publish(a.id, 'u'), h.service.publish(b.id, 'u')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(codeOf(lost.reason)).toBe('stale_base');
      expect(await prisma.recommendationDataset.count({ where: { status: 'published' } })).toBe(1);
      expect((await stateRow()).revision).toBe(r0 + 1);
    });

    it('an identifier edit waits for the graph lock, bumps the revision and makes an older draft soft-stale', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const r0 = (await stateRow()).revision;
      const d: any = await h.service.createDraft(plus(2, 'book-e'), 'u', { base_revision: r0 });
      const node = await prisma.recommendationNode.findUniqueOrThrow({ where: { slug: 'book-d' } });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const holder = prisma.$transaction(async (tx) => {
        await lockGraph(tx as any);
        await gate;
      }, { timeout: 30_000 });
      await sleep(150);
      let done = false;
      const op = h.admin.addIdentifier(node.id, { kind: 'asin', value: 'B00ABC1234' }, 'u').then(() => (done = true));
      await sleep(500);
      expect(done).toBe(false);
      release();
      await holder;
      await op;
      expect((await stateRow()).revision).toBe(r0 + 1);
      expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('stale_base_ack_required');
      await h.admin.resolve(d.id, { import_plan: { ack: { stale_base: true } } }, 'u');
      expect(((await h.service.publish(d.id, 'u')) as any).status).toBe('published');
    });

    it('a merge bumps the revision; export lists the tombstone; verify stays green in tables mode', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const r0 = (await stateRow()).revision;
      const [c, dd] = await Promise.all(['book-c', 'book-d'].map((slug) => prisma.recommendationNode.findUniqueOrThrow({ where: { slug } })));
      await h.admin.merge(c.id, { loser_id: dd.id, acknowledge: true }, 'u');
      expect((await stateRow()).revision).toBe(r0 + 1);
      const ex: any = await h.admin.exportGraph();
      expect(ex.merged_nodes).toEqual([expect.objectContaining({ uid: dd.id, slug: 'book-d', merged_into_id: c.id })]);
      expect(ex.graph_revision).toBe(r0 + 1);
      expect(((await h.admin.verify()) as any)).toMatchObject({ ok: true, mode: 'tables_integrity' });
    });

    it('archived rows can no longer be re-published', async () => {
      const h = boot('tables');
      const old = await addRow(h, base(), { status: 'archived', published_at: new Date() });
      expect(codeOf(await rejectsWith(h.service.publish(old.id, 'u')))).toBe('archived_not_publishable');
    });
  });
});
