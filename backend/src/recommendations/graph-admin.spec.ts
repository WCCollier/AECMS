import { BadRequestException, NotFoundException } from '@nestjs/common';
import { addPublished, addRow, codeOf, harness, liveTables, rejectsWith, sleep } from './__testing__/harness';
import { ds, edge, node, uidOf } from './__testing__/builders';
import { parseDataset } from './dataset.schema';
import { deriveRehearsal } from './graph-admin.service';

const base = () =>
  ds({
    wave: 1,
    seeds: ['rev-a'],
    nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c'), node('book-d')],
    edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
  });
const next = (wave = 2) => ds({ wave, seeds: ['rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-c' ? { ...n, public_note: `edited in wave ${wave}` } : n)), edges: base().edges });

describe('backfill', () => {
  it('dry run reports counts, over-120 ids, deduped edges and blocking items, and writes nothing', async () => {
    const h = harness();
    const dup = base();
    dup.edges.push({ ...dup.edges[0], id: 'e9' });
    await addPublished(h, dup);
    const before = h.prisma.__snapshot();
    const res: any = await h.admin.backfill(false, 'u');
    expect(res).toMatchObject({ dry_run: true, nodes: 4, edges: 4, summary: { created: 4 }, deduped_edges: [{ id: 'e9', reason: 'duplicate_evidence' }], over_120_ids: [] });
    expect(h.prisma.__snapshot()).toEqual(before);
  });

  it('reports ids over 120 characters and refuses to apply them', async () => {
    const h = harness();
    const payload: any = JSON.parse(JSON.stringify(base()));
    const longSlug = 'x'.repeat(130);
    payload.nodes[3].id = longSlug;
    payload.edges[2].to = longSlug;
    await addPublished(h, payload);
    const dry: any = await h.admin.backfill(false, 'u');
    expect(dry.over_120_ids).toEqual([longSlug]);
    const err = await rejectsWith(h.admin.backfill(true, 'u'));
    expect(codeOf(err)).toBe('plan_blocked');
    expect(h.prisma.__tables.recommendationNode).toHaveLength(0);
  });

  it('apply is strict (blocking items -> 409 plan_blocked, nothing written) and idempotent', async () => {
    const h = harness();
    const row = await addPublished(h, base());
    const first: any = await h.admin.backfill(true, 'u');
    expect(first.import_report).toMatchObject({ kind: 'backfill', mode: 'strict', counts: { created: 4, edges_added: 3 } });
    expect(first.import_report.last_backfill_at).toEqual(expect.any(String));
    const snapshot = h.prisma.__snapshot();
    const second: any = await h.admin.backfill(true, 'u');
    expect(Object.values(second.import_report.counts).reduce((a: number, b: any) => a + b, 0)).toBe(0);
    const tablesOnly = (s: any) => ({ ...s, recommendationDataset: undefined, auditLog: undefined, recommendationPublishedGraph: undefined });
    expect(tablesOnly(h.prisma.__snapshot())).toEqual(tablesOnly(snapshot));

    // a blocking item in the stored plan target: uid_mismatch via a published payload carrying a wrong uid
    const h2 = harness();
    await addPublished(h2, base());
    await h2.admin.backfill(true, 'u');
    const bad: any = JSON.parse(JSON.stringify(base()));
    bad.nodes[2].uid = uidOf(h2.prisma, 'book-d');
    h2.prisma.__tables.recommendationDataset[0].payload = bad;
    const before = h2.prisma.__snapshot();
    expect(codeOf(await rejectsWith(h2.admin.backfill(true, 'u')))).toBe('plan_blocked');
    expect(h2.prisma.__snapshot()).toEqual(before);
    expect(row.id).toBeTruthy();
  });

  it('refuses without a published dataset, and audits an apply', async () => {
    const h = harness();
    await expect(h.admin.backfill(false, 'u')).rejects.toBeInstanceOf(BadRequestException);
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.graph_backfilled' }));
  });
});

describe('verify', () => {
  it('is red before the backfill and green after, covering every check', async () => {
    const h = harness();
    await addPublished(h, base());
    const before: any = await h.admin.verify();
    expect(before.ok).toBe(false);
    await h.admin.backfill(true, 'u');
    const v: any = await h.admin.verify();
    expect(v).toMatchObject({
      ok: true,
      counts: { nodes_active: 4, nodes_archived: 0, nodes_merged: 0, edges_active: 3, seeds: 1, shortlist_items: 0 },
      payload_checksum: { equal: true },
      slugs_equal: true, edge_public_ids_equal: true, edges_have_active_endpoints: true, reachability_equal: true,
      second_apply_changes: 0, slug_namespace_ok: true, active_public_id_unique: true, match_index_present: true,
      deduped_edges: [], defaulted_decisions: 0, last_shadow_apply: { error: null, matches_published: true },
      rehearsal: { recorded: false },
    });
    expect(v.payload_checksum.assembled).toBe(v.payload_checksum.stored);
  });

  it('is read-only: running it changes no row', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const before = h.prisma.__snapshot();
    await h.admin.verify();
    expect(h.prisma.__snapshot()).toEqual(before);
  });

  it('flags every kind of drift', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const t = h.prisma.__tables;
    t.recommendationNode.find((n: any) => n.slug === 'book-c').name = 'Tampered';
    expect((await h.admin.verify()).payload_checksum!.equal).toBe(false);
    t.recommendationNode.find((n: any) => n.slug === 'book-c').name = 'Book C';
    t.recommendationNode.find((n: any) => n.slug === 'book-d').status = 'archived';
    const v: any = await h.admin.verify();
    expect(v.ok).toBe(false);
    expect(v.edges_have_active_endpoints).toBe(false);
    expect(v.slugs_equal).toBe(false);
    t.recommendationNode.find((n: any) => n.slug === 'book-d').status = 'active';
    t.recommendationNodeSlugAlias.push({ slug: 'book-c', node_id: uidOf(h.prisma, 'book-d'), retired_in_wave: 1 });
    expect((await h.admin.verify()).slug_namespace_ok).toBe(false);
    t.recommendationNodeSlugAlias.pop();
    t.recommendationPublishedGraph.find((r: any) => r.key === 'match_index').dataset_id = 'other';
    expect((await h.admin.verify()).match_index_present).toBe(false);
  });

  it('reports deduped edges and fails on them', async () => {
    const h = harness();
    const dup = base();
    dup.edges.push({ ...dup.edges[0], id: 'e9' });
    await addPublished(h, dup);
    await h.admin.backfill(true, 'u');
    const v: any = await h.admin.verify();
    expect(v.deduped_edges).toHaveLength(1);
    expect(v.ok).toBe(false);
  });
});

describe('rehearsal', () => {
  const prepared = async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const draft: any = await h.service.createDraft(next(), 'u');
    return { h, draft };
  };

  it('changes nothing live, and records a rehearsal on the draft only', async () => {
    const { h, draft } = await prepared();
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    const publishedBefore = structuredClone(h.prisma.__tables.recommendationDataset.find((r: any) => r.status === 'published'));
    const tablesBefore = liveTables(h);
    const bytesBefore = JSON.stringify(await h.service.getPublicGraph());
    const res: any = await h.admin.rehearse(draft.id, 'u');
    expect(res.rehearsal).toMatchObject({ dataset_id: draft.id, wave: 2, roundtrip_equal: true });
    expect(Object.values(res.rehearsal.counts).reduce((a: number, b: any) => a + b, 0)).toBeGreaterThan(0);
    expect(res.import_report).toMatchObject({ kind: 'rehearsal', mode: 'dry_run', error: null, defaulted_decisions: [] });
    expect(liveTables(h)).toEqual(tablesBefore); // every recommendation_* table incl. read models
    expect(h.prisma.__tables.recommendationDataset.find((r: any) => r.status === 'published')).toEqual(publishedBefore);
    expect(JSON.stringify(await h.service.getPublicGraph())).toBe(bytesBefore);
    const row = h.prisma.__tables.recommendationDataset.find((r: any) => r.id === draft.id);
    expect(row.status).toBe('draft');
    expect(row.published_at).toBeNull();
    expect(row.applied_at).toBeNull();
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.graph_rehearsed' }));
  });

  it('works in tables mode too, with the same guarantees', async () => {
    const { h, draft } = await prepared();
    h.store['recommendations.graph_source'] = 'tables';
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    const before = liveTables(h);
    expect(((await h.admin.rehearse(draft.id, 'u')) as any).rehearsal.roundtrip_equal).toBe(true);
    expect(liveTables(h)).toEqual(before);
  });

  it('409 plan_not_confirmed before any database work', async () => {
    const { h, draft } = await prepared();
    const calls = h.prisma.$queryRaw.mock.calls.length;
    expect(codeOf(await rejectsWith(h.admin.rehearse(draft.id, 'u')))).toBe('plan_not_confirmed');
    expect(h.prisma.$queryRaw.mock.calls.length).toBe(calls); // not even the warm-up ran
  });

  it('409 rehearse_invalid for a non-draft; 404 for an unknown id', async () => {
    const { h } = await prepared();
    const pub = h.prisma.__tables.recommendationDataset.find((r: any) => r.status === 'published');
    expect(codeOf(await rejectsWith(h.admin.rehearse(pub.id, 'u')))).toBe('rehearse_invalid');
    await expect(h.admin.rehearse('nope', 'u')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('409 plan_blocked with the plan when decisions are missing, and nothing is written', async () => {
    const { h } = await prepared();
    const wrong = uidOf(h.prisma, 'book-d');
    const bad = ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c', 'book', { uid: wrong }), node('book-d')], edges: base().edges });
    const draft = await addRow(h, bad);
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    const before = liveTables(h);
    const err = await rejectsWith(h.admin.rehearse(draft.id, 'u'));
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({ code: 'plan_blocked', plan: { blocking_items: expect.arrayContaining([expect.objectContaining({ code: 'uid_mismatch' })]) } });
    expect(liveTables(h)).toEqual(before);
  });

  it('a timeout returns 503 publish_timeout with nothing written', async () => {
    const { h, draft } = await prepared();
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    const before = h.prisma.__snapshot();
    const realTx = h.prisma.$transaction;
    h.prisma.$transaction = async () => {
      throw Object.assign(new Error('closed'), { code: 'P2028' });
    };
    const err = await rejectsWith(h.admin.rehearse(draft.id, 'u'));
    h.prisma.$transaction = realTx;
    expect(err.getStatus()).toBe(503);
    expect(codeOf(err)).toBe('publish_timeout');
    expect(h.prisma.__snapshot()).toEqual(before);
  });

  it('reports roundtrip_equal false when the apply would not reproduce the dataset (deduped edges)', async () => {
    const { h } = await prepared();
    const dup = next();
    dup.edges.push({ ...dup.edges[0], id: 'dupe' });
    const draft = await addRow(h, dup);
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    expect(((await h.admin.rehearse(draft.id, 'u')) as any).rehearsal.roundtrip_equal).toBe(false);
  });
});

describe('resolve', () => {
  it('sets saved_at/saved_by on the server and ignores client-supplied values', async () => {
    const h = harness();
    const d = await addRow(h, base());
    const res: any = await h.admin.resolve(d.id, { import_plan: { saved_at: '2000-01-01T00:00:00.000Z', saved_by: 'hacker', nodes: {} } }, 'owner-1');
    expect(res.import_plan.saved_by).toBe('owner-1');
    expect(Date.parse(res.import_plan.saved_at)).toBeGreaterThan(Date.parse('2026-01-01'));
    expect(res.apply_plan).toMatchObject({ summary: { created: 4 } });
    expect(h.prisma.__tables.recommendationDataset[0].import_plan.saved_by).toBe('owner-1');
  });

  it('rejects unknown keys, slugs not in the dataset, unknown uids and bad enums with 400', async () => {
    const h = harness();
    const d = await addRow(h, base());
    const bad = (plan: any) => rejectsWith(h.admin.resolve(d.id, { import_plan: plan }, 'u'));
    expect(await bad({ nope: 1 })).toBeInstanceOf(BadRequestException);
    expect(await bad({ nodes: { ghost: { action: 'new' } } })).toBeInstanceOf(BadRequestException);
    expect(await bad({ nodes: { 'book-c': { action: 'bind', uid: '00000000-0000-4000-8000-000000000000' } } })).toBeInstanceOf(BadRequestException);
    expect(await bad({ nodes: { 'book-c': { action: 'explode' } } })).toBeInstanceOf(BadRequestException);
    expect(await bad({ nodes: { 'book-c': { action: 'bind' } } })).toBeInstanceOf(BadRequestException);
    expect(await bad({ nodes: { 'book-c': { slug_collision: 'new_work_rename' } } })).toBeInstanceOf(BadRequestException);
    expect(await bad({ ack: { surprise: true } })).toBeInstanceOf(BadRequestException);
  });

  it('plan() returns a fresh dry-run plan', async () => {
    const h = harness();
    const d = await addRow(h, base());
    expect(await h.admin.plan(d.id)).toMatchObject({ apply_plan: { blocking: false, summary: { created: 4 } } });
  });
});

describe('derived rehearsal record (R) and (P)', () => {
  const at = (n: number) => new Date(1_800_000_000_000 + n * 1000);
  const iso = (n: number) => at(n).toISOString();
  const counts = { created: 1 };
  const plan = { saved_at: iso(0) };
  const row = (id: string, report: any, extra: any = {}) => ({ id, wave: 2, published_at: null, applied_at: null, import_plan: plan, import_report: report, ...extra });
  const rehearsal = (n: number, over: any = {}) => row('r', { kind: 'rehearsal', mode: 'dry_run', counts, roundtrip_equal: true, rehearsed_at: iso(n), defaulted_decisions: [], error: null, ...over });
  const backfill = (n: number) => row('b', { kind: 'backfill', counts, last_backfill_at: iso(n), defaulted_decisions: [], error: null }, { published_at: at(0), applied_at: at(n) });

  it('is false when no backfill has run', () => {
    expect(deriveRehearsal([rehearsal(10)]).recorded).toBe(false);
  });
  it('(R) a clean rehearsal later than the latest backfill counts', () => {
    expect(deriveRehearsal([backfill(5), rehearsal(10)])).toMatchObject({ recorded: true, kind: 'rehearsal', dataset_id: 'r', wave: 2 });
  });
  it('a rehearsal earlier than the latest backfill does not count (new epoch)', () => {
    expect(deriveRehearsal([rehearsal(10), backfill(20)]).recorded).toBe(false);
  });
  it('(P) a clean real publish or reapply later than the backfill counts', () => {
    const pub = row('p', { kind: 'publish', counts, defaulted_decisions: [], error: null }, { published_at: at(30), applied_at: at(31) });
    expect(deriveRehearsal([backfill(5), pub])).toMatchObject({ recorded: true, kind: 'publish' });
    const re = row('p', { kind: 'reapply', counts, defaulted_decisions: [], error: null, last_backfill_at: iso(5) }, { published_at: at(30), applied_at: at(31) });
    expect(deriveRehearsal([backfill(5), re]).recorded).toBe(true);
  });
  it('requires saved_at, no error, no defaulted decisions, at least one change and a true round trip', () => {
    expect(deriveRehearsal([backfill(5), { ...rehearsal(10), import_plan: { saved_at: null } }]).recorded).toBe(false);
    expect(deriveRehearsal([backfill(5), rehearsal(10, { error: 'x' })]).recorded).toBe(false);
    expect(deriveRehearsal([backfill(5), rehearsal(10, { defaulted_decisions: [{}] })]).recorded).toBe(false);
    expect(deriveRehearsal([backfill(5), rehearsal(10, { counts: { created: 0 } })]).recorded).toBe(false);
    expect(deriveRehearsal([backfill(5), rehearsal(10, { roundtrip_equal: false })]).recorded).toBe(false);
  });
  it('a later reapply that overwrote the backfill report still carries last_backfill_at, so older rehearsals stay invalid', () => {
    const published = row('pub', { kind: 'reapply', counts: { created: 0 }, last_backfill_at: iso(20), defaulted_decisions: [], error: null }, { published_at: at(0), applied_at: at(25) });
    expect(deriveRehearsal([published, rehearsal(10)]).recorded).toBe(false);
  });
});

describe('cutover runbook: backfill -> verify -> rehearse -> gate -> flip -> rollback -> re-cutover', () => {
  it('walks the whole sequence', async () => {
    const h = harness();
    await addPublished(h, base());
    const tick = () => sleep(4);

    expect((await h.admin.verify()).ok).toBe(false);
    await h.admin.backfill(true, 'u');
    await tick();
    expect((await h.admin.verify()).ok).toBe(true);

    // gate: verify is green but nothing has been rehearsed yet
    let err = await rejectsWith(h.admin.setFlags({ graph_source: 'tables' }, 'u'));
    expect(codeOf(err)).toBe('cutover_gate_failed');
    expect(err.getResponse()).toMatchObject({ failing: ['rehearsal'] });
    expect(await h.admin.getFlags()).toEqual({ graph_source: 'dataset', reading_list: 'off' });

    // rehearse on a draft (no wave pending), then the gate holds
    const draft: any = await h.service.createDraft(next(), 'u');
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    await tick();
    await h.admin.rehearse(draft.id, 'u');
    expect((await h.admin.verify()).rehearsal).toMatchObject({ recorded: true, kind: 'rehearsal', dataset_id: draft.id, wave: 2 });
    expect(await h.admin.setFlags({ graph_source: 'tables' }, 'u')).toEqual({ graph_source: 'tables', reading_list: 'off' });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.flags_changed', metadata: { from: 'dataset', to: 'tables' } }));

    // rollback is instant and ungated
    expect(await h.admin.setFlags({ graph_source: 'dataset' }, 'u')).toEqual({ graph_source: 'dataset', reading_list: 'off' });

    // re-cutover needs the WHOLE gate again: a new backfill apply starts a new rehearsal epoch
    await tick();
    await h.admin.backfill(true, 'u');
    await tick();
    expect((await h.admin.verify()).rehearsal.recorded).toBe(false);
    err = await rejectsWith(h.admin.setFlags({ graph_source: 'tables' }, 'u'));
    expect(codeOf(err)).toBe('cutover_gate_failed');
    expect(err.getResponse().failing).toEqual(['rehearsal']);

    // a reapply (which overwrites the backfill's report) must not resurrect the old rehearsal
    await h.admin.reapply(h.prisma.__tables.recommendationDataset.find((r: any) => r.status === 'published').id, 'u');
    expect((await h.admin.verify()).rehearsal.recorded).toBe(false);

    // a fresh rehearsal satisfies it again
    await tick();
    await h.admin.rehearse(draft.id, 'u');
    expect(await h.admin.setFlags({ graph_source: 'tables' }, 'u')).toEqual({ graph_source: 'tables', reading_list: 'off' });

    // deleting the rehearsed draft deletes the record with it
    await h.admin.setFlags({ graph_source: 'dataset' }, 'u');
    await h.service.deleteDraft(draft.id, 'u');
    expect((await h.admin.verify()).rehearsal.recorded).toBe(false);
  });

  it('a clean real wave (P) satisfies the gate without any rehearsal', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    await sleep(4);
    const draft: any = await h.service.createDraft(next(), 'u');
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    expect(((await h.service.publish(draft.id, 'u')) as any).table_apply).toBe('ok');
    expect((await h.admin.verify()).rehearsal).toMatchObject({ recorded: true, kind: 'publish' });
    expect((await h.admin.setFlags({ graph_source: 'tables' }, 'u')).graph_source).toBe('tables');
  });

  it('the gate also fails on blocking items and on defaulted decisions, and lists each failing check', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    h.prisma.__tables.recommendationDataset[0].import_report.defaulted_decisions = [{ code: 'x', slug: 'y', applied: 'z' }];
    const err = await rejectsWith(h.admin.setFlags({ graph_source: 'tables' }, 'u'));
    expect(err.getResponse().failing).toEqual(expect.arrayContaining(['verify', 'defaulted_decisions', 'rehearsal']));
  });

  it('refuses to flip without a published dataset', async () => {
    const h = harness();
    expect(codeOf(await rejectsWith(h.admin.setFlags({ graph_source: 'tables' }, 'u')))).toBe('cutover_gate_failed');
  });
});

describe('merge endpoint', () => {
  const setup = async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    return h;
  };

  it('400 acknowledge_required without acknowledge: true', async () => {
    const h = await setup();
    const err = await rejectsWith(h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-d') }, 'u'));
    expect(err.getStatus()).toBe(400);
    expect(codeOf(err)).toBe('acknowledge_required');
  });

  it('409 merge_invalid: loser equals survivor, already merged, survivor not active; 404 for unknown ids', async () => {
    const h = await setup();
    const c = uidOf(h.prisma, 'book-c');
    const d = uidOf(h.prisma, 'book-d');
    expect(codeOf(await rejectsWith(h.admin.merge(c, { loser_id: c, acknowledge: true }, 'u')))).toBe('merge_invalid');
    await h.admin.merge(c, { loser_id: d, acknowledge: true }, 'u');
    expect(codeOf(await rejectsWith(h.admin.merge(c, { loser_id: d, acknowledge: true }, 'u')))).toBe('merge_invalid');
    expect(codeOf(await rejectsWith(h.admin.merge(d, { loser_id: uidOf(h.prisma, 'rev-a'), acknowledge: true }, 'u')))).toBe('merge_invalid');
    await expect(h.admin.merge('nope', { loser_id: c, acknowledge: true }, 'u')).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.admin.merge(c, { loser_id: 'nope', acknowledge: true }, 'u')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('merges, refreshes the read models, and audits enough for a future unmerge', async () => {
    const h = await setup();
    h.store['recommendations.graph_source'] = 'tables';
    const c = uidOf(h.prisma, 'book-c');
    const d = uidOf(h.prisma, 'book-d');
    const res: any = await h.admin.merge(c, { loser_id: d, acknowledge: true }, 'u');
    expect(res).toMatchObject({ survivor_id: c, loser_id: d, loser_slug: 'book-d' });
    const body: any = (await h.service.getPublicGraph() as any).dataset.payload;
    expect(body.nodes.map((n: any) => n.id)).not.toContain('book-d');
    expect(body.edges.map((e: any) => e.id).sort()).toEqual(['e1', 'e2', 'e3']); // e3 now points at book-c
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.node_merged', metadata: expect.objectContaining({ loser_id: d, repointed_edge_ids: expect.any(Array), retired_edge_ids: expect.any(Array) }) }));
  });

  it('takes the publish advisory lock before touching anything', async () => {
    const h = await setup();
    h.prisma.$executeRaw.mockClear();
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-d'), acknowledge: true }, 'u');
    const sql = h.prisma.$executeRaw.mock.calls.map((c: any[]) => (c[0] as string[]).join(''));
    expect(sql[0]).toContain('pg_advisory_xact_lock(hashtext(\'recommendations_graph\'))');
  });

  it('a hook registered by a later feature repoints its own rows', async () => {
    const h = await setup();
    const repoint = jest.fn();
    (h.engine as any).hooks = [{ countReaders: async () => new Map(), repointOnMerge: repoint }];
    const c = uidOf(h.prisma, 'book-c');
    const d = uidOf(h.prisma, 'book-d');
    await h.admin.merge(c, { loser_id: d, acknowledge: true }, 'u');
    expect(repoint).toHaveBeenCalledWith(expect.anything(), d, c);
  });
});

describe('identifiers', () => {
  const setup = async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    return h;
  };

  it('normalizes an ISBN-10 to ISBN-13 and keeps the original in value_raw; idempotent', async () => {
    const h = await setup();
    const c = uidOf(h.prisma, 'book-c');
    const row: any = await h.admin.addIdentifier(c, { kind: 'isbn', value: '0-7564-0474-6' }, 'u');
    expect(row).toMatchObject({ kind: 'isbn', value_norm: '9780756404741', value_raw: '0-7564-0474-6', source: 'manual', created_by: 'u' });
    await h.admin.addIdentifier(c, { kind: 'isbn', value: '9780756404741' }, 'u');
    expect(h.prisma.__tables.recommendationIdentifier).toHaveLength(1);
    expect((await h.admin.listIdentifiers(c))).toHaveLength(1);
  });

  it('409 identifier_conflict for a strong kind owned by another active node; alias kinds are allowed to overlap', async () => {
    const h = await setup();
    const c = uidOf(h.prisma, 'book-c');
    const d = uidOf(h.prisma, 'book-d');
    await h.admin.addIdentifier(c, { kind: 'isbn', value: '9780756404741' }, 'u');
    const err = await rejectsWith(h.admin.addIdentifier(d, { kind: 'isbn', value: '9780756404741' }, 'u'));
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('identifier_conflict');
    await h.admin.addIdentifier(c, { kind: 'title_alias', value: 'The Shared Alt' }, 'u');
    await h.admin.addIdentifier(d, { kind: 'title_alias', value: 'The Shared Alt' }, 'u');
    expect(h.prisma.__tables.recommendationIdentifier.filter((i: any) => i.kind === 'title_alias')).toHaveLength(2);
  });

  it('400 for an invalid ISBN checksum, 404 for unknown nodes and identifiers; delete works and refreshes the match index', async () => {
    const h = await setup();
    const c = uidOf(h.prisma, 'book-c');
    await expect(h.admin.addIdentifier(c, { kind: 'isbn', value: '9780756404742' }, 'u')).rejects.toBeInstanceOf(BadRequestException);
    await expect(h.admin.addIdentifier('nope', { kind: 'isbn', value: '9780756404741' }, 'u')).rejects.toBeInstanceOf(NotFoundException);
    const row: any = await h.admin.addIdentifier(c, { kind: 'asin', value: 'b00abc1234' }, 'u');
    const mi = () => h.prisma.__tables.recommendationPublishedGraph.find((r: any) => r.key === 'match_index').body.books.find((b: any) => b.slug === 'book-c');
    expect(mi().asin).toEqual(['B00ABC1234']);
    await h.admin.removeIdentifier(c, row.id);
    expect(mi().asin).toEqual([]);
    await expect(h.admin.removeIdentifier(c, row.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('is not part of the public payload, only of the match-index row', async () => {
    const h = await setup();
    h.store['recommendations.graph_source'] = 'tables';
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn', value: '9780756404741' }, 'u');
    expect(JSON.stringify(await h.service.getPublicGraph())).not.toContain('9780756404741');
    expect(JSON.stringify(h.prisma.__tables.recommendationPublishedGraph.find((r: any) => r.key === 'match_index').body)).toContain('9780756404741');
  });
});

describe('nodes list and detail', () => {
  it('filters by status, kind and text, paginates (page_size capped at 100) and reports reader_count 0', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    const all: any = await h.admin.listNodes({});
    expect(all).toMatchObject({ total: 4, page: 1, page_size: 50 });
    expect(all.data.every((n: any) => n.reader_count === 0)).toBe(true);
    expect((await h.admin.listNodes({ kind: 'book' })).total).toBe(2);
    expect((await h.admin.listNodes({ q: 'book c' })).total).toBe(1);
    expect((await h.admin.listNodes({ status: 'archived' })).total).toBe(0);
    expect((await h.admin.listNodes({ page_size: 1000 })).page_size).toBe(100);
    const detail: any = await h.admin.getNode(uidOf(h.prisma, 'book-c'));
    expect(detail).toMatchObject({ slug: 'book-c', reader_count: 0, identifiers: [], merged_from: [] });
    await expect(h.admin.getNode('nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('export', () => {
  it('re-validates, carries uid and identifiers, and re-uploads as a draft that plans to zero changes', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn', value: '9780756404741' }, 'u');
    const exported: any = await h.admin.exportGraph();
    const parsed = parseDataset(exported);
    expect(parsed.ok).toBe(true);
    expect(exported.wave).toBe(2);
    const c = exported.nodes.find((n: any) => n.id === 'book-c');
    expect(c.uid).toBe(uidOf(h.prisma, 'book-c'));
    expect(c.identifiers).toEqual([{ kind: 'isbn', value: '9780756404741' }]);
    expect(Buffer.byteLength(JSON.stringify(exported))).toBeLessThan(2 * 1024 * 1024);
    const draft: any = await h.service.createDraft(exported, 'u');
    expect(draft.apply_plan.blocking).toBe(false);
    expect(draft.apply_plan.summary).toMatchObject({ created: 0, updated: 0, archived: 0, merged: 0, edges_added: 0, edges_retired: 0 });
  });

  it('survives a rename and a merge: the exported graph starts from authoritative ids', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-d'), acknowledge: true }, 'u');
    const exported: any = await h.admin.exportGraph();
    expect(parseDataset(exported).ok).toBe(true);
    expect(exported.nodes.map((n: any) => n.id)).not.toContain('book-d');
  });
});

describe('concurrency discipline', () => {
  it('every writer takes the same transaction-scoped advisory lock first (publish, rehearse, backfill, merge)', async () => {
    const h = harness();
    const lockOf = (calls: any[][]) => calls.map((c) => (c[0] as string[]).join('')).filter((s) => s.includes('pg_advisory_xact_lock'));
    await addPublished(h, base());
    h.prisma.$executeRaw.mockClear();
    await h.admin.backfill(true, 'u');
    expect(lockOf(h.prisma.$executeRaw.mock.calls).length).toBeGreaterThan(0);
    const draft: any = await h.service.createDraft(next(), 'u');
    await h.admin.resolve(draft.id, { import_plan: {} }, 'u');
    h.prisma.$executeRaw.mockClear();
    await h.admin.rehearse(draft.id, 'u');
    expect(lockOf(h.prisma.$executeRaw.mock.calls).length).toBeGreaterThan(0);
    h.prisma.$executeRaw.mockClear();
    await h.service.publish(draft.id, 'u');
    expect(lockOf(h.prisma.$executeRaw.mock.calls).length).toBeGreaterThan(0);
    h.prisma.$executeRaw.mockClear();
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-d'), acknowledge: true }, 'u');
    expect(lockOf(h.prisma.$executeRaw.mock.calls).length).toBeGreaterThan(0);
  });
});
