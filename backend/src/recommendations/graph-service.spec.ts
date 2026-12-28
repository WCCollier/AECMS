import { HttpException } from '@nestjs/common';
import { addPublished, addRow, codeOf, harness, liveTables, rejectsWith } from './__testing__/harness';
import { applyTo, ds, edge, node, uidOf } from './__testing__/builders';
import { parseDataset } from './dataset.schema';
import { validDataset } from './fixtures';
import { RecommendationsService } from './recommendations.service';

const golden = require('./__fixtures__/graph-envelope-1a9b29e.json');
const FIVE = ['identifiers', 'aliases', 'previous_ids', 'merges', 'uid'];

const base = () =>
  ds({
    wave: 1,
    seeds: ['rev-a'],
    nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c'), node('book-d')],
    edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
  });

const goldenRow = () => ({ ...golden.row, published_at: new Date(golden.row.published_at), generated_at: new Date(golden.row.generated_at) });

describe('public graph, dataset mode: byte equality with base commit 1a9b29e', () => {
  it('serializes byte-identically to the base-commit golden (with and without the graph engine)', async () => {
    const h = harness();
    h.prisma.__tables.recommendationDataset.push(goldenRow());
    expect(JSON.stringify(await h.service.getPublicGraph())).toBe(golden.bytes);
    const bare = new RecommendationsService(h.prisma, h.audit, {} as any);
    expect(JSON.stringify(await bare.getPublicGraph())).toBe(golden.bytes);
  });

  it('has no `features` key and keeps the exact envelope shape', async () => {
    const h = harness();
    h.prisma.__tables.recommendationDataset.push(goldenRow());
    const res: any = await h.service.getPublicGraph();
    expect(Object.keys(res)).toEqual(['published', 'dataset']);
    expect(Object.keys(res.dataset)).toEqual(['id', 'wave', 'generated_at', 'published_at', 'payload', 'stats']);
  });

  it('stays byte-identical after the tables are populated (shadow apply changes nothing public)', async () => {
    const h = harness();
    h.prisma.__tables.recommendationDataset.push(goldenRow());
    await applyTo(h.prisma, golden.row.payload);
    expect(JSON.stringify(await h.service.getPublicGraph())).toBe(golden.bytes);
  });

  it('reports the empty state', async () => {
    expect(await harness().service.getPublicGraph()).toEqual({ published: false, dataset: null });
  });
});

describe('leak test: dataset-only fields never reach a public response, in either mode', () => {
  const withFields = () =>
    ds({
      nodes: [
        node('rev-a', 'reviewer'),
        node('book-c', 'book', { uid: '11111111-1111-4111-8111-111111111111', identifiers: [{ kind: 'isbn', value: '9780756404741' }], aliases: ['Alt Title'], previous_ids: ['old-c'], merges: ['gone-c'] }),
      ],
      edges: [edge('e1', 'rev-a', 'book-c')],
    });

  it('dataset mode: the response is the stored payload minus all five fields, and none appears anywhere', async () => {
    const h = harness();
    const stored = withFields();
    await addPublished(h, stored);
    const res: any = await h.service.getPublicGraph();
    const expected = { ...stored, nodes: stored.nodes.map((n: any) => Object.fromEntries(Object.entries(n).filter(([k]) => !FIVE.includes(k)))) };
    expect(res.dataset.payload).toEqual(expected);
    const text = JSON.stringify(res);
    for (const f of FIVE) expect(text).not.toContain(`"${f}"`);
    expect(text).not.toContain('11111111-1111');
  });

  it('tables mode: uid is present, the four private fields are not, and the stored payload is not leaked', async () => {
    const h = harness({ source: 'tables' });
    const stored = withFields();
    const row = await addPublished(h, stored);
    await h.admin.backfill(true, 'u');
    const res: any = await h.service.getPublicGraph();
    expect(res.dataset.id).toBe(row.id);
    expect(res.dataset.payload.nodes.every((n: any) => typeof n.uid === 'string')).toBe(true);
    const text = JSON.stringify(res);
    for (const f of ['identifiers', 'aliases', 'previous_ids', 'merges']) expect(text).not.toContain(`"${f}"`);
    expect(text).not.toContain('11111111-1111');
  });

  it('even a stored read-model body that wrongly carries private fields is stripped on the way out', async () => {
    const h = harness({ source: 'tables' });
    const row = await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const gr = h.prisma.__tables.recommendationPublishedGraph.find((r: any) => r.key === 'graph');
    gr.body.nodes[0].identifiers = [{ kind: 'isbn', value: 'x' }];
    gr.body.nodes[0].merges = ['z'];
    const res: any = await h.service.getPublicGraph();
    expect(res.dataset.id).toBe(row.id);
    expect(JSON.stringify(res)).not.toMatch(/identifiers|merges/);
  });
});

describe('tables mode reads', () => {
  it('serves the materialized read model, and self-heals a missing or stale row', async () => {
    const h = harness({ source: 'tables' });
    const row = await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const rows = h.prisma.__tables.recommendationPublishedGraph;
    const fresh: any = await h.service.getPublicGraph();
    expect(fresh.dataset.payload.nodes).toHaveLength(4);

    rows.splice(0, rows.length); // missing
    const healed: any = await h.service.getPublicGraph();
    expect(healed.dataset.payload).toEqual(fresh.dataset.payload);
    expect(rows.map((r: any) => r.key).sort()).toEqual(['graph', 'match_index']);

    rows.find((r: any) => r.key === 'graph').dataset_id = 'some-older-dataset'; // stale
    rows.find((r: any) => r.key === 'graph').body = { ...fresh.dataset.payload, nodes: [] };
    const again: any = await h.service.getPublicGraph();
    expect(again.dataset.payload.nodes).toHaveLength(4);
    expect(rows.find((r: any) => r.key === 'graph').dataset_id).toBe(row.id);
  });

  it('never replaces a live graph with an unpopulated table set', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, base());
    const res: any = await h.service.getPublicGraph();
    expect(res.dataset.payload.nodes).toHaveLength(4); // fell back to the stored dataset
    expect(res.dataset.payload.nodes[0].uid).toBeUndefined();
  });
});

describe('publish in dataset mode (shadow dual-write)', () => {
  it('runs today\'s publish transaction, archives the previous one, and reports table_apply ok', async () => {
    const h = harness();
    const old = await addPublished(h, base());
    const draft = await addRow(h, ds({ wave: 2, nodes: base().nodes, edges: base().edges, seeds: ['rev-a'] }));
    const res: any = await h.service.publish(draft.id, 'u1');
    expect(res).toMatchObject({ id: draft.id, status: 'published', table_apply: 'ok' });
    const rows = h.prisma.__tables.recommendationDataset;
    expect(rows.find((r: any) => r.id === old.id).status).toBe('archived');
    expect(rows.find((r: any) => r.id === draft.id)).toMatchObject({ status: 'published', published_by: 'u1' });
    expect(rows.find((r: any) => r.id === draft.id).import_report).toMatchObject({ kind: 'publish', mode: 'shadow', error: null });
    expect(h.prisma.__tables.recommendationNode).toHaveLength(4);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.dataset_published' }));
  });

  it('a thrown shadow apply does not fail publish(); the response says failed and reapply can retry', async () => {
    const h = harness();
    const draft = await addRow(h, base());
    const real = h.prisma.recommendationNode.createMany;
    h.prisma.recommendationNode.createMany = async () => {
      throw new Error('boom');
    };
    const res: any = await h.service.publish(draft.id, 'u');
    expect(res).toMatchObject({ status: 'published', table_apply: 'failed' });
    const row = h.prisma.__tables.recommendationDataset.find((r: any) => r.id === draft.id);
    expect(row.status).toBe('published');
    expect(row.import_report.error).toBe('boom');
    expect(h.prisma.__tables.recommendationNode).toHaveLength(0);
    h.prisma.recommendationNode.createMany = real;
    const retry = await h.admin.reapply(draft.id, 'u');
    expect(retry.table_apply).toBe('ok');
    expect(h.prisma.__tables.recommendationNode).toHaveLength(4);
  });

  it('blocking conflicts do not block: defaults are taken, recorded, and surfaced as applied_with_defaults', async () => {
    const h = harness();
    const w1 = await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const wrong = uidOf(h.prisma, 'book-d');
    const w2 = ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c', 'book', { uid: wrong }), node('book-d')], edges: base().edges });
    const draft = await addRow(h, w2);
    const res: any = await h.service.publish(draft.id, 'u');
    expect(res.table_apply).toBe('applied_with_defaults');
    const report = h.prisma.__tables.recommendationDataset.find((r: any) => r.id === draft.id).import_report;
    expect(report.blocking_suppressed).toBe(true);
    expect(report.defaulted_decisions).toEqual([{ code: 'uid_mismatch', slug: 'book-c', applied: 'ignored_uid' }]);
    expect(w1.id).not.toBe(draft.id);
    // the cutover gate refuses until explicit decisions are recorded and re-applied
    expect((await h.admin.verify()).defaulted_decisions).toBe(1);
    await h.admin.resolve(draft.id, { import_plan: { nodes: { 'book-c': { action: 'bind', uid: uidOf(h.prisma, 'book-c') } } } }, 'u');
    expect((await h.admin.reapply(draft.id, 'u')).table_apply).toBe('ok');
    expect((await h.admin.verify()).defaulted_decisions).toBe(0);
  });

  it('runs the warm-up first, retrying up to 3 times', async () => {
    const h = harness();
    const draft = await addRow(h, base());
    h.prisma.$queryRaw.mockRejectedValueOnce(new Error('cold')).mockRejectedValueOnce(new Error('cold')).mockResolvedValue([{}]);
    await h.service.publish(draft.id, 'u');
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('still publishes when the warm-up never succeeds (today\'s behaviour decides)', async () => {
    const h = harness();
    const draft = await addRow(h, base());
    h.prisma.$queryRaw.mockRejectedValue(new Error('down'));
    const res: any = await h.service.publish(draft.id, 'u');
    expect(res.status).toBe('published');
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(3);
  });
});

describe('publish in tables mode (one strict transaction)', () => {
  it('applies, archives the previous dataset, regenerates the read models and records the report', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const draft = await addRow(h, ds({ wave: 2, seeds: ['rev-a'], nodes: [...base().nodes, node('book-e')], edges: [...base().edges, edge('e4', 'rev-a', 'book-e')] }));
    const res: any = await h.service.publish(draft.id, 'u');
    expect(res).toMatchObject({ status: 'published', table_apply: 'ok' });
    const graph: any = await h.service.getPublicGraph();
    expect(graph.dataset.id).toBe(draft.id);
    expect(graph.dataset.payload.nodes).toHaveLength(5);
    expect(h.prisma.__tables.recommendationDataset.find((r: any) => r.id === draft.id).import_report).toMatchObject({ kind: 'publish', mode: 'strict' });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.dataset_published', metadata: expect.objectContaining({ apply: expect.objectContaining({ mode: 'strict' }) }) }));
  });

  it('a blocked publish returns 409 plan_blocked with the plan and writes nothing', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const wrong = uidOf(h.prisma, 'book-d');
    const draft = await addRow(h, ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c', 'book', { uid: wrong }), node('book-d')], edges: base().edges }));
    const before = h.prisma.__snapshot();
    const err = await rejectsWith(h.service.publish(draft.id, 'u'));
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({ code: 'plan_blocked', plan: { blocking: true, blocking_items: expect.arrayContaining([expect.objectContaining({ code: 'uid_mismatch' })]) } });
    expect(h.prisma.__snapshot()).toEqual(before);
  });

  it('a transaction timeout (P2028) returns 503 publish_timeout and leaves nothing written', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const draft = await addRow(h, ds({ wave: 2, seeds: ['rev-a'], nodes: [...base().nodes, node('book-e')], edges: base().edges }));
    const before = h.prisma.__snapshot();
    const realTx = h.prisma.$transaction;
    h.prisma.$transaction = async () => {
      throw Object.assign(new Error('Transaction already closed'), { code: 'P2028' });
    };
    const err = await rejectsWith(h.service.publish(draft.id, 'u'));
    h.prisma.$transaction = realTx;
    expect(err.getStatus()).toBe(503);
    expect(codeOf(err)).toBe('publish_timeout');
    expect(h.prisma.__snapshot()).toEqual(before);
  });

  it('passes explicit timeout and maxWait to the interactive transaction', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const draft = await addRow(h, base());
    const spy = jest.spyOn(h.prisma, '$transaction');
    await h.service.publish(draft.id, 'u');
    expect(spy).toHaveBeenCalledWith(expect.any(Function), { timeout: 60_000, maxWait: 10_000 });
  });

  it('refuses to re-publish a published dataset', async () => {
    const h = harness({ source: 'tables' });
    const row = await addPublished(h, base());
    await expect(h.service.publish(row.id, 'u')).rejects.toThrow('already published');
  });
});

describe('re-publishing the previous dataset', () => {
  it('reverses archivals, renames and edge changes, but not merges', async () => {
    const h = harness({ source: 'tables' });
    const w1 = base();
    const r1 = await addPublished(h, w1);
    await h.admin.backfill(true, 'u');
    const uidC = uidOf(h.prisma, 'book-c');
    const w2 = ds({
      wave: 2, seeds: ['rev-a'],
      nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c2', 'book', { name: 'Book C', previous_ids: ['book-c'], merges: ['book-d'] })],
      edges: [edge('e1', 'rev-a', 'book-c2'), edge('e2', 'auth-b', 'book-c2', { relation: 'co-publishes', edge_type: 'authorship' })],
    });
    const d2 = await addRow(h, w2);
    await h.admin.resolve(d2.id, { import_plan: { ack: { merges: ['book-d'] } } }, 'u');
    await h.service.publish(d2.id, 'u');
    expect(uidOf(h.prisma, 'book-c2')).toBe(uidC);
    // roll back: publish w1 again as a new draft row (same content)
    const d3 = await addRow(h, ds({ wave: 3, seeds: ['rev-a'], nodes: w1.nodes, edges: w1.edges }));
    await h.service.publish(d3.id, 'u');
    expect(uidOf(h.prisma, 'book-c')).toBe(uidC); // rename reversed
    const bookD = h.prisma.__tables.recommendationNode.find((n: any) => n.slug.startsWith('book-d'));
    expect(bookD.status).toBe('merged'); // the merge is NOT reversed
    expect(r1.id).toBeTruthy();
  });
});

describe('suggestions use the seam and store the node uid', () => {
  const ptr = (over: Record<string, unknown> = {}) => ({ book_title: 'Brand New', author_name: 'Some Author', recommended_by: 'Rev A', reference_url: 'https://blog.example.com/p', ...over });

  it.each(['dataset', 'tables'] as const)('populates matched_anchor_ref in %s mode', async (source) => {
    const h = harness({ source });
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    await h.service.createSuggestion(ptr() as any, null);
    const s = h.prisma.__tables.recommendationSuggestion[0];
    expect(s.matched_anchor_node_id).toBe('rev-a');
    expect(s.matched_anchor_ref).toBe(uidOf(h.prisma, 'rev-a'));
  });

  it('leaves the ref null when the tables do not know the anchor yet, and still works', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.service.createSuggestion(ptr() as any, null);
    expect(h.prisma.__tables.recommendationSuggestion[0]).toMatchObject({ matched_anchor_node_id: 'rev-a', matched_anchor_ref: null });
  });

  it('resolves matched_anchor_node_id to the current slug after a rename (admin list, bot list and triage)', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    await h.service.createSuggestion(ptr() as any, null);
    const renamed = ds({ wave: 2, seeds: ['rev-a2'], nodes: [node('rev-a2', 'reviewer', { name: 'Rev A', previous_ids: ['rev-a'] }), node('auth-b', 'author'), node('book-c'), node('book-d')], edges: base().edges.map((e) => ({ ...e, from: e.from === 'rev-a' ? 'rev-a2' : e.from })) });
    await applyTo(h.prisma, renamed);
    const bot = await h.service.listSuggestionsForAgent({ status: 'pending', limit: 10, offset: 0 });
    expect(bot.suggestions[0].matched_anchor_node_id).toBe('rev-a2');
    const admin = await h.service.listSuggestions({});
    expect((admin.data[0] as any).matched_anchor_node_id).toBe('rev-a2');
    const id = h.prisma.__tables.recommendationSuggestion[0].id;
    const triaged: any = await h.service.updateSuggestion(id, { status: 'accepted', triage_reason: 'ok' }, 'u');
    expect(triaged.matched_anchor_node_id).toBe('rev-a2');
    expect(JSON.stringify(triaged)).not.toContain('matched_anchor_ref');
  });

  it('follows a merge: the suggestion points at the survivor\'s slug', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    await h.service.createSuggestion(ptr({ recommended_by: 'Auth B' }) as any, null);
    const survivor = uidOf(h.prisma, 'rev-a');
    const loser = uidOf(h.prisma, 'auth-b');
    await h.admin.merge(survivor, { loser_id: loser, acknowledge: true }, 'u');
    const bot = await h.service.listSuggestionsForAgent({ status: 'pending', limit: 10, offset: 0 });
    expect(bot.suggestions[0].matched_anchor_node_id).toBe('rev-a');
    expect(h.prisma.__tables.recommendationSuggestion[0].matched_anchor_ref).toBe(survivor);
  });
});

describe('createDraft and listDatasets additions', () => {
  it('createDraft returns apply_plan and accepts the new optional node fields', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const input = validDataset();
    input.nodes[2].identifiers = [{ kind: 'isbn', value: '9780756404741' }];
    input.nodes[2].aliases = ['Alt'];
    const res: any = await h.service.createDraft(input, 'u');
    expect(res.apply_plan).toMatchObject({ blocking: expect.any(Boolean), summary: expect.objectContaining({ created: expect.any(Number) }) });
    expect(h.prisma.__tables.recommendationDataset.at(-1).payload.nodes[2].identifiers).toEqual([{ kind: 'isbn', value: '9780756404741' }]);
  });

  it('listDatasets gives each draft a plan_summary and no summary for published rows', async () => {
    const h = harness();
    await addPublished(h, base());
    await addRow(h, base());
    const rows: any[] = await h.service.listDatasets();
    expect(rows.find((r) => r.status === 'draft').plan_summary).toMatchObject({ created: 4 });
    expect(rows.find((r) => r.status === 'published').plan_summary).toBeNull();
  });

  it('still returns a draft when the apply plan cannot be computed', async () => {
    const h = harness();
    jest.spyOn(h.engine, 'previewPlan').mockRejectedValue(new Error('relation does not exist'));
    const res: any = await h.service.createDraft(validDataset(), 'u');
    expect(res.apply_plan).toBeNull();
    expect(res.status).toBe('draft');
  });
});

describe('the existing parse still strips unknown keys', () => {
  it('drops keys that are not part of the schema', () => {
    const d: any = validDataset();
    d.nodes[0].secret = 'x';
    expect((parseDataset(d) as any).data.nodes[0].secret).toBeUndefined();
  });
});

export { liveTables };
