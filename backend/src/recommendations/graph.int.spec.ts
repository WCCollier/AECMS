/**
 * Integration tests against a REAL Postgres (Phase 32 PR 0). They are skipped unless RECS_TEST_DATABASE_URL is set,
 * and they refuse to run against anything but a throwaway container on 127.0.0.1 / localhost port 55432 or 55434
 * (never Neon, never a shared or remote database): they delete every recommendation_* row before each test.
 *
 *   docker run -d --name cb-recs-pr0-pg -e POSTGRES_PASSWORD=throwaway -e POSTGRES_DB=recs_pr0 -p 127.0.0.1:55432:5432 postgres:17-alpine
 *   (apply migrations with prisma migrate deploy against that URL)
 *   RECS_TEST_DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55432/recs_pr0 npx jest src/recommendations/graph.int.spec.ts
 *   (Phase B QA uses -p 127.0.0.1:55434:5432 with POSTGRES_DB=recs_versb)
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
/** Only explicit local throwaway ports: never a remote host, never another port, never neon.tech. */
export const isThrowawayUrl = (u: string | undefined) =>
  !!u && /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost):(55432|55434)\/[a-z0-9_]+$/i.test(u) && !/neon\.tech/i.test(u);
const safe = isThrowawayUrl(url);
if (url && !safe) throw new Error('RECS_TEST_DATABASE_URL must be the throwaway postgres on 127.0.0.1 or localhost, port 55432 or 55434 (and never neon.tech)');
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

  describe('dataset versioning, phase B on real tables', () => {
    const plus = (wave: number, slug: string) =>
      ds({ wave, seeds: ['rev-z', 'rev-a'], nodes: [...base().nodes, node(slug)], edges: [...base().edges, edge(`x-${slug}`, 'rev-a', slug)], shortlist: base().shortlist });
    const stateRow = async () => (await pool.query('SELECT * FROM recommendation_graph_state')).rows[0];
    const nodeRow = (slug: string) => prisma.recommendationNode.findUniqueOrThrow({ where: { slug } });
    /** wave 1 published + backfilled, then wave 2 published: wave 1's row is archived. */
    async function withArchived() {
      const h = boot('tables');
      const first = await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const d: any = await h.service.createDraft(plus(2, 'book-e'), 'u', { base_revision: (await stateRow()).revision });
      await h.service.publish(d.id, 'u');
      return { h, archivedId: first.id as string, liveId: d.id as string };
    }

    it('the phase B migration is additive, idempotent, and leaves the old code\'s inserts working through the column defaults', async () => {
      const sql = fs.readFileSync(path.join(__dirname, '../../prisma/migrations/20261228140000_recommendation_dataset_versioning_phase_b/migration.sql'), 'utf8');
      await pool.query(sql);
      await pool.query(sql);
      const cols = (t: string) => pool.query("SELECT column_name, column_default, is_nullable FROM information_schema.columns WHERE table_name = $1", [t]).then((r) => Object.fromEntries(r.rows.map((x) => [x.column_name, x])));
      const nodes = await cols('recommendation_nodes');
      expect(nodes.field_provenance).toMatchObject({ is_nullable: 'NO' });
      expect(String(nodes.field_provenance.column_default)).toMatch(/'\{\}'/);
      expect(String(nodes.edit_version.column_default)).toBe('0');
      expect(Object.keys(await cols('recommendation_datasets'))).toEqual(expect.arrayContaining(['restores_dataset_id', 'restores_revision']));
      // an insert that names none of the new columns (the previous release) still works
      await pool.query("INSERT INTO recommendation_nodes (id, slug, kind, name, match_key, first_wave, last_wave, updated_at) VALUES ('old-code', 'old-code', 'book', 'n', 'k', 1, 1, now())");
      expect((await pool.query("SELECT field_provenance, edit_version FROM recommendation_nodes WHERE id = 'old-code'")).rows[0]).toEqual({ field_provenance: {}, edit_version: 0 });
    });

    it('restore: archived row untouched, base is the live revision, idempotent, and publishing it is a normal forward publish with lineage', async () => {
      const { h, archivedId } = await withArchived();
      const before = JSON.stringify(await prisma.recommendationDataset.findUniqueOrThrow({ where: { id: archivedId } }));
      const r: any = await h.service.restoreDataset(archivedId, 'u');
      expect(r).toMatchObject({ deduplicated: false, restores_dataset_id: archivedId, base_revision: (await stateRow()).revision, base_status: 'current' });
      expect(JSON.stringify(await prisma.recommendationDataset.findUniqueOrThrow({ where: { id: archivedId } }))).toBe(before);
      expect(((await h.service.restoreDataset(archivedId, 'u')) as any)).toMatchObject({ id: r.id, deduplicated: true });
      expect(codeOf(await rejectsWith(h.service.publish(r.id, 'u')))).toBe('plan_blocked'); // book-e would be archived: needs the ack
      await h.admin.resolve(r.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
      const out: any = await h.service.publish(r.id, 'u');
      expect(out).toMatchObject({ wave: 3, restores_dataset_id: archivedId });
      expect((await nodeRow('book-e')).status).toBe('archived');
      expect((await prisma.recommendationDataset.findUniqueOrThrow({ where: { id: archivedId } })).status).toBe('archived');
      expect(((await h.admin.verify()) as any).ok).toBe(true);
    });

    it('concurrent restore requests (real advisory locks) create exactly one draft', async () => {
      const { h, archivedId } = await withArchived();
      const results: any[] = await Promise.all(Array.from({ length: 6 }, () => h.service.restoreDataset(archivedId, 'u')));
      expect(new Set(results.map((x) => x.id)).size).toBe(1);
      expect(results.filter((x) => !x.deduplicated)).toHaveLength(1);
      expect(await prisma.recommendationDataset.count({ where: { restores_dataset_id: archivedId } })).toBe(1);
    });

    it('a restore captures its base under the graph lock: it waits for a publish in flight and sees the revision AFTER it', async () => {
      const { h, archivedId } = await withArchived();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const r0 = (await stateRow()).revision;
      const holder = prisma.$transaction(async (tx) => {
        await lockGraph(tx as any);
        await tx.$executeRaw`UPDATE recommendation_graph_state SET revision = revision + 1`;
        await gate;
      }, { timeout: 30_000 });
      await sleep(150);
      let done = false;
      const op = h.service.restoreDataset(archivedId, 'u').then((x: any) => ((done = true), x));
      await sleep(500);
      expect(done).toBe(false);
      release();
      await holder;
      const r: any = await op;
      expect(r.base_revision).toBe(r0 + 1); // never the pre-publish value
    });

    it('a restore and an identical ordinary upload each keep their own draft under real concurrency', async () => {
      const { h, archivedId } = await withArchived();
      const [restore, upload]: any[] = await Promise.all([h.service.restoreDataset(archivedId, 'u'), h.service.createDraft(base(), 'u', { base_revision: 0 })]);
      expect(restore.id).not.toBe(upload.id);
      expect((await prisma.recommendationDataset.findUniqueOrThrow({ where: { id: upload.id } })).restores_dataset_id).toBeNull();
      expect((await prisma.recommendationDataset.findUniqueOrThrow({ where: { id: upload.id } })).base_revision).toBe(0);
    });

    it('field editor on real tables: provenance JSON, edit_version increment, revision bump, read model refresh', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const n0 = await nodeRow('book-c');
      const r0 = (await stateRow()).revision;
      const res: any = await h.admin.editNodeFields(n0.id, { expected_version: n0.edit_version, fields: { public_note: 'by hand', tone: 'wry', hop: 5 } }, 'admin-1');
      expect(res.graph_revision).toBe(r0 + 1);
      const n = await nodeRow('book-c');
      expect(n).toMatchObject({ public_note: 'by hand', hop: 5, edit_version: n0.edit_version + 1 });
      expect((n.metadata as any).tone).toBe('wry');
      expect((n.field_provenance as any).public_note).toMatchObject({ source: 'admin', by: 'admin-1', revision: r0 + 1 });
      const rm = (await prisma.recommendationPublishedGraph.findUniqueOrThrow({ where: { key: 'graph' } })).body as any;
      expect(rm.nodes.find((x: any) => x.id === 'book-c')).toMatchObject({ public_note: 'by hand', hop: 5, tone: 'wry' });
      expect(((await h.admin.verify()) as any).ok).toBe(true);
    });

    it('two editors with the same version: exactly one wins, the other gets edit_conflict (real lock + counter)', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const n0 = await nodeRow('book-c');
      const results = await Promise.allSettled([
        h.admin.editNodeFields(n0.id, { expected_version: n0.edit_version, fields: { public_note: 'A' } }, 'a'),
        h.admin.editNodeFields(n0.id, { expected_version: n0.edit_version, fields: { public_note: 'B' } }, 'b'),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(codeOf(lost.reason)).toBe('edit_conflict');
      const n = await nodeRow('book-c');
      expect(['A', 'B']).toContain(n.public_note);
      expect(n.edit_version).toBe(n0.edit_version + 1);
    });

    it('an edit waits for a publish in flight (graph lock) and the older draft then needs the stale-base acknowledgement', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const r0 = (await stateRow()).revision;
      const d: any = await h.service.createDraft(plus(2, 'book-e'), 'u', { base_revision: r0 });
      const n0 = await nodeRow('book-d');
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const holder = prisma.$transaction(async (tx) => {
        await lockGraph(tx as any);
        await gate;
      }, { timeout: 30_000 });
      await sleep(150);
      let done = false;
      const op = h.admin.editNodeFields(n0.id, { expected_version: n0.edit_version, fields: { hop: 9 } }, 'a').then(() => (done = true));
      await sleep(500);
      expect(done).toBe(false);
      release();
      await holder;
      await op;
      expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('stale_base_ack_required');
    });

    it('a stale snapshot never silently overwrites an admin edit: it blocks with field_conflict, and keep/accept both work on real rows', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const n0 = await nodeRow('book-c');
      await h.admin.editNodeFields(n0.id, { expected_version: n0.edit_version, fields: { public_note: 'admin words' } }, 'a');
      const snap = (wave: number) => ds({ wave, seeds: ['rev-z', 'rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-c' ? { ...n, public_note: 'dataset words' } : n)), edges: base().edges, shortlist: base().shortlist });
      const d: any = await h.service.createDraft(snap(2), 'u', { base_revision: (await stateRow()).revision });
      expect(d.apply_plan.blocking_items.map((b: any) => b.code)).toContain('field_conflict');
      expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('plan_blocked');
      expect((await nodeRow('book-c')).public_note).toBe('admin words');
      await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', 'public_note', 'accept_incoming') } }, 'u');
      await h.service.publish(d.id, 'u');
      const n = await nodeRow('book-c');
      expect(n.public_note).toBe('dataset words');
      expect((n.field_provenance as any).public_note).toMatchObject({ source: 'dataset', wave: 2 });
      expect(((await h.admin.verify()) as any).ok).toBe(true);
    });

    /** A decision bound to the values the plan showed. */
    const decide = (plan: any, slug: string, field: string, choice: string) => {
      const c = plan.field_conflicts.find((x: any) => x.slug === slug && x.field === field);
      return { [slug]: { field_conflicts: { [field]: { choice, admin_hash: c.admin_hash, incoming_hash: c.incoming_hash } } } };
    };
    const noteSnap = (wave: number, note: string) => ds({ wave, seeds: ['rev-z', 'rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-c' ? { ...n, public_note: note } : n)), edges: base().edges, shortlist: base().shortlist });

    it('review fix: an accept_incoming decision does not survive a later admin edit, and reapply / backfill keep that edit (real rows)', async () => {
      const h = boot('tables');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      let n = await nodeRow('book-c');
      await h.admin.editNodeFields(n.id, { expected_version: n.edit_version, fields: { public_note: 'admin v1' } }, 'a');
      const d: any = await h.service.createDraft(noteSnap(2, 'dataset words'), 'u', { base_revision: (await stateRow()).revision });
      await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', 'public_note', 'accept_incoming') } }, 'u');
      // an admin edits the same field after the decision was saved: publish must not overwrite it
      n = await nodeRow('book-c');
      await h.admin.editNodeFields(n.id, { expected_version: n.edit_version, fields: { public_note: 'admin v2' } }, 'a');
      expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('stale_base_ack_required');
      // acknowledging the generic stale base with the OLD decision still does not let it overwrite the newer admin value
      const stored = (await h.admin.plan(d.id)).import_plan;
      await h.admin.resolve(d.id, { import_plan: { nodes: stored.nodes, ack: { ...stored.ack, stale_base: true } } }, 'u');
      expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('plan_blocked');
      expect((await nodeRow('book-c')).public_note).toBe('admin v2');
      // decide again for the new values, publish
      const again: any = await h.admin.plan(d.id);
      await h.admin.resolve(d.id, { import_plan: { nodes: decide(again.apply_plan, 'book-c', 'public_note', 'accept_incoming'), ack: { stale_base: true } } }, 'u');
      await h.service.publish(d.id, 'u');
      expect((await nodeRow('book-c')).public_note).toBe('dataset words');
      // a LATER admin edit survives reapply and backfill
      n = await nodeRow('book-c');
      await h.admin.editNodeFields(n.id, { expected_version: n.edit_version, fields: { public_note: 'admin later' } }, 'a');
      await h.admin.reapply(d.id, 'u');
      expect((await nodeRow('book-c')).public_note).toBe('admin later');
      await h.admin.backfill(true, 'u');
      const after = await nodeRow('book-c');
      expect(after.public_note).toBe('admin later');
      expect((after.field_provenance as any).public_note.source).toBe('admin');
      expect(((await h.admin.verify()) as any).ok).toBe(true);
    });

    it('review fix: merging transfers the loser\'s admin edits (JSONB provenance), and a conflicting survivor edit needs acknowledgement', async () => {
      const h = boot('tables');
      await addPublished(h, ds({ wave: 1, seeds: ['rev-z', 'rev-a'], nodes: [...base().nodes, node('book-dup', 'book', { name: 'Book Dup', author: 'Other Author' })], edges: [...base().edges, edge('e-dup', 'rev-a', 'book-dup')], shortlist: base().shortlist }));
      await h.admin.backfill(true, 'u');
      const c = await nodeRow('book-c');
      const dup = await nodeRow('book-dup');
      await h.admin.editNodeFields(dup.id, { expected_version: dup.edit_version, fields: { public_note: 'loser note', tone: 'wry', hop: 4 } }, 'a');
      await h.admin.editNodeFields(c.id, { expected_version: c.edit_version, fields: { hop: 2 } }, 'a');
      const err: any = await rejectsWith(h.admin.merge(c.id, { loser_id: dup.id, acknowledge: true }, 'u'));
      expect(codeOf(err)).toBe('merge_admin_fields_conflict');
      expect((await nodeRow('book-dup')).status).toBe('active');
      const res: any = await h.admin.merge(c.id, { loser_id: dup.id, acknowledge: true, acknowledge_admin_fields: true }, 'u');
      expect(res.admin_fields_transferred.sort()).toEqual(['public_note', 'tone']);
      expect(res.admin_fields_dropped).toEqual([{ field: 'hop', loser_value: 4, survivor_value: 2 }]);
      const n = await nodeRow('book-c');
      expect(n).toMatchObject({ public_note: 'loser note', hop: 2 });
      expect((n.metadata as any).tone).toBe('wry');
      expect((n.field_provenance as any).public_note.source).toBe('admin');
      expect(((await h.admin.verify()) as any).ok).toBe(true);
    });

    it('review fix: restoring a dataset that lists the merged loser BEFORE the survivor keeps the survivor\'s content (real rows)', async () => {
      const h = boot('tables');
      const survivor = node('book-c', 'book', { public_note: 'survivor note' });
      const loser = node('book-dup', 'book', { name: 'Book Dup', author: 'Other Author', public_note: 'loser note' });
      const others = base().nodes.filter((n: any) => n.id !== 'book-c');
      const w1 = ds({ wave: 1, seeds: ['rev-z', 'rev-a'], nodes: [...others, loser, survivor], edges: [...base().edges, edge('e-dup', 'rev-a', 'book-dup')], shortlist: base().shortlist });
      const first = await addPublished(h, w1);
      await h.admin.backfill(true, 'u');
      await h.admin.merge((await nodeRow('book-c')).id, { loser_id: (await nodeRow('book-dup')).id, acknowledge: true }, 'u');
      const live2 = ds({ wave: 2, seeds: ['rev-z', 'rev-a'], nodes: [...others, node('book-c', 'book', { public_note: 'newer live note' })], edges: base().edges, shortlist: base().shortlist });
      const d2: any = await h.service.createDraft(live2, 'u', { base_revision: (await stateRow()).revision });
      await h.admin.resolve(d2.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
      await h.service.publish(d2.id, 'u');
      const r: any = await h.service.restoreDataset(first.id, 'u');
      await h.admin.resolve(r.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
      await h.service.publish(r.id, 'u');
      expect((await nodeRow('book-c')).public_note).toBe('survivor note');
      expect(await prisma.recommendationNode.count({ where: { status: 'merged' } })).toBe(1);
    });

    it('legacy dataset mode refuses node edits and writes nothing', async () => {
      const h = boot('dataset');
      await addPublished(h, base());
      await h.admin.backfill(true, 'u');
      const n0 = await nodeRow('book-c');
      const before = await dump();
      expect(codeOf(await rejectsWith(h.admin.editNodeFields(n0.id, { expected_version: 0, fields: { hop: 3 } }, 'a')))).toBe('edit_requires_tables_mode');
      expect(await dump()).toBe(before);
    });

    it('the tombstone diff is derived read-only from the real tables', async () => {
      const { h, archivedId } = await withArchived();
      const before = await live();
      const r: any = await h.service.restoreDataset(archivedId, 'u');
      expect(r.apply_plan.tombstones.nodes_archived).toEqual([expect.objectContaining({ slug: 'book-e' })]);
      expect(r.apply_plan.tombstones.edges_retired).toEqual([expect.objectContaining({ public_id: 'x-book-e' })]);
      const after = await live();
      expect(after).toBe(before); // planning touched no graph table
    });

    it('the throwaway-URL guard accepts only local 55432 / 55434', () => {
      for (const ok of ['postgresql://postgres:x@127.0.0.1:55432/recs_pr0', 'postgresql://postgres:x@127.0.0.1:55434/recs_versb', 'postgres://u:p@localhost:55434/d_1']) expect(isThrowawayUrl(ok)).toBe(true);
      for (const bad of [
        'postgresql://postgres:x@127.0.0.1:5432/recs', 'postgresql://postgres:x@127.0.0.1:55433/recs', 'postgresql://postgres:x@db.example.com:55434/recs',
        'postgresql://postgres:x@ep-x.neon.tech:55434/recs', 'postgresql://postgres:x@127.0.0.1:554340/recs', 'postgresql://postgres:x@127.0.0.1.evil.com:55434/recs', undefined, '',
      ]) expect(isThrowawayUrl(bad as any)).toBe(false);
    });
  });
});
