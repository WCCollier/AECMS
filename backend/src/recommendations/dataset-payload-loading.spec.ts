import { addPublished, addRow, harness } from './__testing__/harness';
import { ds, edge, node } from './__testing__/builders';
import { diffDatasets } from './dataset.schema';

/** List and status queries must not load dataset payloads they never read. */

const w1 = () => ds({ wave: 1, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c')] });
const w2 = () => ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c'), node('book-e')], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'rev-a', 'book-e')] });

/** Every argument passed to a recommendationDataset read, in order. */
function spyReads(h: any) {
  const calls: { fn: string; args: any }[] = [];
  for (const fn of ['findMany', 'findFirst', 'findUnique']) {
    const orig = h.prisma.recommendationDataset[fn].bind(h.prisma.recommendationDataset);
    h.prisma.recommendationDataset[fn] = (args: any) => {
      calls.push({ fn, args });
      return orig(args);
    };
  }
  return calls;
}

describe('listDatasets payload loading', () => {
  it('lists metadata only, then fetches payloads for drafts and the published row', async () => {
    const h = harness();
    const pub = await addPublished(h, w1(), { wave: 1 });
    const draft = await addRow(h, w2(), { created_at: new Date(Date.now() + 1000) });
    const archived = await addRow(h, w1(), { status: 'archived', created_at: new Date(Date.now() - 5000) });
    const calls = spyReads(h);

    const rows: any[] = await h.service.listDatasets();

    const list = calls.filter((c) => c.fn === 'findMany');
    expect(list[0].args.select).toBeDefined();
    expect(list[0].args.select.payload).toBeUndefined();
    expect(list[0].args.select.status).toBe(true);
    expect(list[0].args.take).toBe(100);
    const payloadFetch = list.slice(1);
    expect(payloadFetch).toHaveLength(1);
    expect(payloadFetch[0].args.select).toEqual({ id: true, payload: true });
    expect([...payloadFetch[0].args.where.id.in].sort()).toEqual([draft.id, pub.id].sort());
    expect(payloadFetch[0].args.where.id.in).not.toContain(archived.id);

    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r).not.toHaveProperty('payload');
    const d = rows.find((r) => r.id === draft.id);
    expect(d.diff_vs_published).toEqual(diffDatasets(w2(), w1()));
    expect(rows.find((r) => r.id === pub.id).diff_vs_published).toBeNull();
    expect(rows.find((r) => r.id === archived.id).diff_vs_published).toBeNull();
  });

  it('fetches no payloads at all when there are no drafts', async () => {
    const h = harness();
    await addPublished(h, w1(), { wave: 1 });
    await addRow(h, w1(), { status: 'archived' });
    const calls = spyReads(h);
    const rows: any[] = await h.service.listDatasets();
    expect(calls.filter((c) => c.fn === 'findMany')).toHaveLength(1);
    expect(rows.every((r) => r.diff_vs_published === null)).toBe(true);
  });

  it('with drafts but no published row, diffs against nothing and fetches only draft payloads', async () => {
    const h = harness();
    const draft = await addRow(h, w2());
    const calls = spyReads(h);
    const rows: any[] = await h.service.listDatasets();
    const fetch = calls.filter((c) => c.fn === 'findMany')[1];
    expect(fetch.args.where.id.in).toEqual([draft.id]);
    expect(rows[0].diff_vs_published).toEqual(diffDatasets(w2(), null));
  });

  it('a published row that falls outside the 100 listed rows is not used for the diff (unchanged behaviour)', async () => {
    const h = harness();
    await addPublished(h, w1(), { wave: 1, created_at: new Date(Date.now() - 10_000_000) });
    for (let i = 0; i < 100; i++) await addRow(h, w2(), { status: i === 0 ? 'draft' : 'archived', created_at: new Date(Date.now() + i * 1000) });
    const calls = spyReads(h);
    const rows: any[] = await h.service.listDatasets();
    expect(rows).toHaveLength(100);
    expect(rows.some((r) => r.status === 'published')).toBe(false);
    expect(calls.filter((c) => c.fn === 'findMany')[1].args.where.id.in).toHaveLength(1);
    expect(rows.find((r) => r.status === 'draft').diff_vs_published).toEqual(diffDatasets(w2(), null));
  });
});

describe('getStatus payload loading', () => {
  it('selects no payload for the published row or the drafts, and keeps its output', async () => {
    const h = harness({ source: 'tables' });
    const pub = await addPublished(h, w1(), { wave: 1, label: 'first' });
    const draft = await addRow(h, w2(), { label: 'next', summary: 's' });
    const calls = spyReads(h);

    const status: any = await h.admin.getStatus();

    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.args.select).toBeDefined();
      expect(c.args.select.payload).toBeUndefined();
    }
    expect(status).toMatchObject({ published_dataset_id: pub.id, published_wave: 1, published_label: 'first', twin_warning: false });
    expect(status.drafts).toHaveLength(1);
    expect(status.drafts[0]).toMatchObject({ id: draft.id, label: 'next', summary: 's', plan_confirmed: false, supersedes_id: null });
  });
});

describe('other dataset reads that never use the payload', () => {
  it('deleteDraft selects only id, status and wave', async () => {
    const h = harness();
    const draft = await addRow(h, w2());
    const calls = spyReads(h);
    await h.service.deleteDraft(draft.id);
    expect(calls[0].args.select).toEqual({ id: true, status: true, wave: true });
  });
});
