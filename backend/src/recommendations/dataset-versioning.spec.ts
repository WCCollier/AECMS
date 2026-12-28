import { addPublished, addRow, codeOf, harness, rejectsWith } from './__testing__/harness';
import { archiveOk, ds, edge, node, uidOf } from './__testing__/builders';
import { buildBackstageServer } from '../agent/backstage-tools';
import { datasetContentHash } from './dataset-hash';
import { baseStatusOf } from './recommendations.service';

/** Dataset versioning, Phase A: server-owned sequence, idempotency, superseding, graded staleness, explicit archive confirmation. */

const base = (wave = 1) =>
  ds({
    wave,
    seeds: ['rev-a'],
    nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c'), node('book-d')],
    edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
  });
/** base + one more node: a pure addition, so nothing is archived */
const plus = (wave = 2, slug = 'book-e', over: Record<string, unknown> = {}) =>
  ds({ wave, seeds: ['rev-a'], nodes: [...base().nodes, node(slug, 'book', over)], edges: [...base().edges, edge(`x-${slug}`, 'rev-a', slug)] });

/** A live graph in tables mode: wave 1 published and backfilled. */
async function live() {
  const h = harness({ source: 'tables' });
  await addPublished(h, base(), { wave: 1 });
  await h.admin.backfill(true, 'u');
  return h;
}
const rev = (h: any) => h.prisma.__tables.recommendationGraphState[0]?.revision ?? 0;
const row = (h: any, id: string) => h.prisma.__tables.recommendationDataset.find((r: any) => r.id === id);

describe('server-assigned wave', () => {
  it('stamps previous published wave + 1 at publish, whatever number the client sent; the client number survives as the label', async () => {
    const h = await live();
    const d = await h.service.createDraft(plus(9, 'book-e'), 'u'); // the client says "wave 9"
    expect(d).toMatchObject({ wave: 9, label: 'wave 9' }); // before publish `wave` is only a label
    const res: any = await h.service.publish(d.id, 'u');
    expect(res.wave).toBe(2); // 1 + 1, not 9
    expect(row(h, d.id)).toMatchObject({ wave: 2, label: 'wave 9', status: 'published' });
    expect((row(h, d.id).payload as any).wave).toBe(9); // the payload itself is immutable
    const e = h.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-e');
    expect(e).toMatchObject({ first_wave: 2, last_wave: 2 });
    expect(h.prisma.__tables.recommendationEdge.find((x: any) => x.public_id === 'x-book-e')).toMatchObject({ first_wave: 2, last_wave: 2 });
    expect(h.prisma.__tables.recommendationPublishedGraph.find((g: any) => g.key === 'graph')).toMatchObject({ wave: 2 });
  });

  it('two datasets that both claim "wave 9" get different, increasing waves; archives are stamped with the server wave', async () => {
    const h = await live();
    const a = await h.service.createDraft(plus(9, 'book-e'), 'u');
    await h.service.publish(a.id, 'u');
    const b = await h.service.createDraft(ds({ wave: 9, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer')], edges: [] }), 'u');
    await h.admin.resolve(b.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    const out: any = await h.service.publish(b.id, 'u');
    expect(out.wave).toBe(3);
    expect(h.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-d')).toMatchObject({ status: 'archived', archived_in_wave: 3 });
  });

  it('a rehearsal stamps the wave the real publish would, and does not bump the stored revision', async () => {
    const h = await live();
    const d = await h.service.createDraft(plus(9, 'book-e'), 'u');
    await h.admin.resolve(d.id, { import_plan: { nodes: {} } }, 'u');
    const before = rev(h);
    const res: any = await h.admin.rehearse(d.id, 'u');
    expect(rev(h)).toBe(before);
    expect(res.rehearsal.roundtrip_equal).toBe(true);
    const plan: any = await h.admin.plan(d.id);
    expect(plan.apply_plan.summary.created).toBe(1);
    const real: any = await h.service.publish(d.id, 'u');
    expect(real.wave).toBe(2);
  });

  it('a generated slug uses the server wave', async () => {
    const h = await live();
    const gen = ds({ wave: 77, seeds: ['rev-a'], nodes: [...base().nodes.filter((n: any) => n.id !== 'book-d'), node('book-d', 'book', { name: 'Totally Unrelated Title', author: 'Someone Else' })], edges: [] });
    // book-d keeps its slug but is a different work: with a node archived first this would collide; the preview carries the server wave
    const plan: any = await h.engine.previewPlan(gen, null);
    expect(plan.wave).toBe(2);
  });
});

describe('content-hash idempotency', () => {
  it('ignores generated_at, wave and label: an identical resubmit returns the open draft instead of a twin', async () => {
    const h = await live();
    const first: any = await h.service.createDraft(plus(5), 'u', { label: 'dossiers' });
    expect(first.deduplicated).toBe(false);
    const again: any = await h.service.createDraft({ ...plus(6), generated_at: '2027-01-01T00:00:00Z' }, 'u', { label: 'retry' });
    expect(again).toMatchObject({ id: first.id, deduplicated: true, idempotent: true });
    expect(h.prisma.__tables.recommendationDataset.filter((r: any) => r.status === 'draft')).toHaveLength(1);
    expect(row(h, first.id).label).toBe('dossiers'); // untouched
    expect(datasetContentHash(plus(5))).toBe(datasetContentHash({ ...plus(6), generated_at: '2027-01-01T00:00:00Z' }));
  });

  it('changed content is a new draft, and a published dataset with the same content is reported as already_live', async () => {
    const h = await live();
    const a: any = await h.service.createDraft(plus(2, 'book-e'), 'u');
    const b: any = await h.service.createDraft(plus(2, 'book-f'), 'u');
    expect(b.id).not.toBe(a.id);
    expect(b.deduplicated).toBe(false);
    const live1: any = await h.service.createDraft(base(), 'u');
    expect(live1.already_live).toBe(true);
  });

  it('once the twin is no longer an open draft, the same content creates a fresh draft', async () => {
    const h = await live();
    const a: any = await h.service.createDraft(plus(2), 'u');
    await h.service.deleteDraft(a.id, 'u');
    const b: any = await h.service.createDraft(plus(2), 'u');
    expect(b.deduplicated).toBe(false);
    expect(b.id).not.toBe(a.id);
  });

  it('dedup never swallows a supersede: the named draft is still retired by the matching draft', async () => {
    const h = await live();
    const old: any = await h.service.createDraft(plus(2, 'book-e'), 'u');
    const twin: any = await h.service.createDraft(plus(2, 'book-f'), 'u');
    const res: any = await h.service.createDraft(plus(3, 'book-f'), 'u', { supersedes_draft_id: old.id });
    expect(res).toMatchObject({ id: twin.id, deduplicated: true, superseded_draft_id: old.id });
    expect(row(h, old.id).status).toBe('superseded');
    expect(row(h, twin.id)).toMatchObject({ status: 'draft', supersedes_id: old.id });
    // resubmitting the identical content while naming ITSELF is a plain dedup, nothing is superseded
    const self: any = await h.service.createDraft(plus(3, 'book-f'), 'u', { supersedes_draft_id: twin.id });
    expect(self).toMatchObject({ id: twin.id, deduplicated: true, superseded_draft_id: null });
    expect(row(h, twin.id).status).toBe('draft');
  });
});

describe('draft superseding', () => {
  it('marks the old draft superseded (kept, with its rehearsal receipts) and carries decisions over unconfirmed', async () => {
    const h = await live();
    const d1: any = await h.service.createDraft(plus(2, 'book-e'), 'u', { base_revision: rev(h) });
    const uid = uidOf(h.prisma, 'book-c');
    await h.admin.resolve(d1.id, { import_plan: { nodes: { 'book-c': { action: 'bind', uid }, 'book-e': { action: 'new' } }, ack: { mass_archive: true, stale_base: true } } }, 'u');
    await h.admin.rehearse(d1.id, 'u');
    const receipts = { plan: row(h, d1.id).import_plan, report: row(h, d1.id).import_report };
    expect(receipts.plan.saved_at).toEqual(expect.any(String));

    // the replacement drops book-e and adds book-g
    const d2: any = await h.service.createDraft(plus(2, 'book-g'), 'u', { supersedes_draft_id: d1.id, base_revision: rev(h) });
    expect(d2.superseded_draft_id).toBe(d1.id);
    expect(d2.carried_decisions).toEqual({ kept: 1, dropped: ['book-e'] });
    const old = row(h, d1.id);
    expect(old.status).toBe('superseded');
    expect(old.import_plan).toEqual(receipts.plan); // receipts preserved exactly
    expect(old.import_report).toEqual(receipts.report);
    const carried = row(h, d2.id).import_plan;
    expect(carried.nodes).toEqual({ 'book-c': { action: 'bind', uid } });
    expect(carried.saved_at).toBeNull(); // the owner must re-confirm
    expect(carried.saved_by).toBeNull();
    expect(carried.ack).toMatchObject({ mass_archive: false, stale_base: false }); // acknowledgements are never carried
    expect(row(h, d2.id).supersedes_id).toBe(d1.id);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.dataset_superseded', resource_id: d1.id }));
  });

  it('drops decisions that point at nodes that no longer exist', async () => {
    const h = await live();
    const d1: any = await h.service.createDraft(plus(2, 'book-e'), 'u');
    await h.admin.resolve(d1.id, { import_plan: { nodes: { 'book-c': { action: 'bind', uid: uidOf(h.prisma, 'book-c') } } } }, 'u');
    row(h, d1.id).import_plan.nodes['book-c'].uid = '00000000-0000-4000-8000-000000000000'; // as if that node were gone
    const d2: any = await h.service.createDraft(plus(2, 'book-g'), 'u', { supersedes_draft_id: d1.id });
    expect(d2.carried_decisions).toEqual({ kept: 0, dropped: ['book-c'] });
    expect(row(h, d2.id).import_plan).toBeNull();
  });

  it('refuses to supersede a draft that does not exist or a row that is not an open draft', async () => {
    const h = await live();
    expect(codeOf(await rejectsWith(h.service.createDraft(plus(2), 'u', { supersedes_draft_id: 'nope' })))).toBe('supersede_target_not_found');
    const pub = h.prisma.__tables.recommendationDataset[0];
    const err = await rejectsWith(h.service.createDraft(plus(2), 'u', { supersedes_draft_id: pub.id }));
    expect(codeOf(err)).toBe('supersede_invalid');
    expect(err.getStatus()).toBe(409);
    expect(h.prisma.__tables.recommendationDataset).toHaveLength(1); // nothing created
    // an already-superseded draft cannot be superseded twice
    const a: any = await h.service.createDraft(plus(2, 'book-e'), 'u');
    await h.service.createDraft(plus(2, 'book-f'), 'u', { supersedes_draft_id: a.id });
    expect(codeOf(await rejectsWith(h.service.createDraft(plus(2, 'book-g'), 'u', { supersedes_draft_id: a.id })))).toBe('supersede_invalid');
  });

  it('a superseded draft can no longer be published, resolved or rehearsed, and cannot be deleted', async () => {
    const h = await live();
    const a: any = await h.service.createDraft(plus(2, 'book-e'), 'u');
    await h.service.createDraft(plus(2, 'book-f'), 'u', { supersedes_draft_id: a.id });
    expect(codeOf(await rejectsWith(h.service.publish(a.id, 'u')))).toBe('draft_superseded');
    await expect(h.admin.resolve(a.id, { import_plan: {} }, 'u')).rejects.toThrow('superseded');
    expect(codeOf(await rejectsWith(h.admin.rehearse(a.id, 'u')))).toBe('rehearse_invalid');
    await expect(h.service.deleteDraft(a.id)).rejects.toThrow('Only drafts');
  });
});

describe('publish refuses anything that is not a draft', () => {
  it.each([
    ['published', 'already_published'],
    ['archived', 'archived_not_publishable'],
    ['superseded', 'draft_superseded'],
  ])('%s -> 409 %s, and nothing changes', async (status, code) => {
    const h = await live();
    const r = await addRow(h, plus(2), { status, published_at: status === 'archived' ? new Date() : null });
    const before = h.prisma.__snapshot();
    const err = await rejectsWith(h.service.publish(r.id, 'u'));
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe(code);
    expect(h.prisma.__snapshot()).toEqual(before);
  });

  it('the same holds in dataset mode', async () => {
    const h = harness();
    const r = await addRow(h, base(), { status: 'archived', published_at: new Date() });
    expect(codeOf(await rejectsWith(h.service.publish(r.id, 'u')))).toBe('archived_not_publishable');
  });
});

describe('graded stale-base guard', () => {
  it('current base publishes; the response carries published_revision and the row records it', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(plus(2), 'u', { base_revision: rev(h) });
    expect(d.base_status).toBe('current');
    const before = rev(h);
    const res: any = await h.service.publish(d.id, 'u');
    expect(res).toMatchObject({ base_status: 'current', published_revision: before + 1 });
    expect(row(h, d.id).published_revision).toBe(before + 1);
    expect(rev(h)).toBe(before + 1);
    expect(h.prisma.__tables.recommendationGraphState[0]).toMatchObject({ last_publish_revision: before + 1, last_dataset_id: d.id });
  });

  it('HARD BLOCK: a competing publish since the base is a 409 stale_base that no acknowledgement overrides', async () => {
    const h = await live();
    const base_revision = rev(h);
    const older: any = await h.service.createDraft(plus(2, 'book-e'), 'u', { base_revision });
    const newer: any = await h.service.createDraft(plus(2, 'book-f'), 'u', { base_revision });
    await h.service.publish(newer.id, 'u');
    await h.admin.resolve(older.id, { import_plan: { ack: { stale_base: true, mass_archive: true } } }, 'u');
    const before = h.prisma.__snapshot();
    const err = await rejectsWith(h.service.publish(older.id, 'u'));
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('stale_base');
    expect(err.getResponse()).toMatchObject({ base_revision, last_publish_revision: base_revision + 1 });
    expect(h.prisma.__snapshot()).toEqual(before);
    expect((await h.admin.getStatus()).drafts.find((x: any) => x.id === older.id)).toMatchObject({ base_status: 'stale_hard' });
  });

  it('SOFT: an admin merge or identifier edit since the base needs the explicit stale-base acknowledgement', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(plus(2), 'u', { base_revision: rev(h) });
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn', value: '0756404746' }, 'u');
    expect((await h.admin.getStatus()).drafts[0].base_status).toBe('stale_soft');
    const err = await rejectsWith(h.service.publish(d.id, 'u'));
    expect(codeOf(err)).toBe('stale_base_ack_required');
    expect(err.getResponse()).toMatchObject({ options: ['ack.stale_base'] });
    await h.admin.resolve(d.id, { import_plan: { ack: { stale_base: true } } }, 'u');
    const ok: any = await h.service.publish(d.id, 'u');
    expect(ok).toMatchObject({ status: 'published', notes: ['stale_base_acknowledged'], base_status: 'stale_soft' });
  });

  it('an admin merge since the base is also soft (and survives the publish: the planner is merge-aware)', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(plus(2), 'u', { base_revision: rev(h) });
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-d'), acknowledge: true }, 'u');
    expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('stale_base_ack_required');
  });

  it('a no-op re-apply (backfill) does not make drafts stale; a backfill that changed something grades soft', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(plus(2), 'u', { base_revision: rev(h) });
    await h.admin.backfill(true, 'u'); // nothing to change
    expect((await h.admin.getStatus()).drafts[0].base_status).toBe('current');
    h.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-c').name = 'Drifted';
    await h.admin.backfill(true, 'u'); // restores the name: a real change
    expect((await h.admin.getStatus()).drafts[0].base_status).toBe('stale_soft');
    expect(d.id).toBeTruthy();
  });

  it('legacy drafts without a base are allowed, with a note', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(plus(2), 'u');
    expect(d.base_status).toBe('unknown');
    const res: any = await h.service.publish(d.id, 'u');
    expect(res).toMatchObject({ status: 'published', base_status: 'unknown', notes: ['legacy_draft_without_base_revision'] });
  });

  it('a base revision ahead of the live graph is rejected at upload', async () => {
    const h = await live();
    const err = await rejectsWith(h.service.createDraft(plus(2), 'u', { base_revision: rev(h) + 5 }));
    expect(err.getResponse()).toMatchObject({ code: 'base_revision_ahead' });
  });

  it('the guard also runs in dataset mode (the shadow path)', async () => {
    const h = harness();
    await h.prisma.recommendationGraphState.create({ data: { key: 'graph', revision: 4, last_publish_revision: 4 } });
    const d = await addRow(h, base(), { base_revision: 2 });
    expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('stale_base');
  });

  it('baseStatusOf grades correctly', () => {
    const st = { revision: 10, last_publish_revision: 7 };
    expect(baseStatusOf(null, st)).toBe('unknown');
    expect(baseStatusOf(6, st)).toBe('stale_hard');
    expect(baseStatusOf(7, st)).toBe('stale_soft');
    expect(baseStatusOf(9, st)).toBe('stale_soft');
    expect(baseStatusOf(10, st)).toBe('current');
  });
});

describe('explicit archive confirmation', () => {
  it('even ONE archived node blocks the publish until the operator acknowledges it, and the plan says how many', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes.filter((n: any) => n.id !== 'book-d'), edges: base().edges.filter((e: any) => e.to !== 'book-d') }), 'u');
    expect(d.apply_plan.blocking_items).toEqual([expect.objectContaining({ code: 'mass_archive', archive_count: 1, large: false, sample: ['book-d'] })]);
    const before = h.prisma.__snapshot();
    const err = await rejectsWith(h.service.publish(d.id, 'u'));
    expect(codeOf(err)).toBe('plan_blocked');
    expect(h.prisma.__snapshot()).toEqual(before);
    await h.admin.resolve(d.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    await h.service.publish(d.id, 'u');
    expect(h.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-d').status).toBe('archived');
  });

  it('flags the old mass-archive case (more than max(20, 10%)) as large', async () => {
    const h = harness({ source: 'tables' });
    const many = ds({ nodes: [node('rev-a', 'reviewer'), ...Array.from({ length: 30 }, (_, i) => node(`b-${i}`))], edges: [] });
    await addPublished(h, many);
    await h.admin.backfill(true, 'u');
    const current = (await h.admin.getStatus()).graph_revision;
    const d: any = await h.service.createDraft(ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('b-0')], edges: [] }), 'u', { base_revision: current });
    expect(d.apply_plan.blocking_items[0]).toMatchObject({ code: 'mass_archive', archive_count: 29, threshold: 20, threshold_applied: 'standard', large: true });
  });

  it('a pure addition archives nothing and is not blocked', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(plus(2), 'u');
    expect(d.apply_plan.blocking).toBe(false);
    expect(archiveOk().ack.mass_archive).toBe(true);
  });
});

describe('graph revision tracking', () => {
  it('bumps on publish, merge and identifier add/remove (and not on a duplicate identifier or a rehearsal)', async () => {
    const h = await live();
    const r0 = rev(h);
    expect(r0).toBeGreaterThan(0); // the backfill that created the graph
    const c = uidOf(h.prisma, 'book-c');
    const ident: any = await h.admin.addIdentifier(c, { kind: 'isbn', value: '0756404746' }, 'u');
    expect(rev(h)).toBe(r0 + 1);
    await h.admin.addIdentifier(c, { kind: 'isbn', value: '0756404746' }, 'u'); // already there: not a mutation
    expect(rev(h)).toBe(r0 + 1);
    await h.admin.removeIdentifier(c, ident.id, 'u');
    expect(rev(h)).toBe(r0 + 2);
    await h.admin.merge(c, { loser_id: uidOf(h.prisma, 'book-d'), acknowledge: true }, 'u');
    expect(rev(h)).toBe(r0 + 3);
    const d: any = await h.service.createDraft(plus(2), 'u');
    await h.admin.resolve(d.id, { import_plan: {} }, 'u');
    await h.admin.rehearse(d.id, 'u');
    expect(rev(h)).toBe(r0 + 3);
    await h.service.publish(d.id, 'u');
    expect(rev(h)).toBe(r0 + 4);
  });

  it('identifier add and remove take the graph lock and write audit events', async () => {
    const h = await live();
    const c = uidOf(h.prisma, 'book-c');
    h.prisma.$executeRaw.mockClear();
    const ident: any = await h.admin.addIdentifier(c, { kind: 'isbn', value: '0756404746' }, 'u');
    expect(h.prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(String(h.prisma.$executeRaw.mock.calls[0][0])).toContain('pg_advisory_xact_lock');
    await h.admin.removeIdentifier(c, ident.id, 'u');
    expect(h.prisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.identifier_added', resource_id: c }));
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.identifier_removed', resource_id: c }));
  });

  it('a failed identifier add rolls back and does not bump', async () => {
    const h = await live();
    const r0 = rev(h);
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn', value: '0756404746' }, 'u');
    const other = uidOf(h.prisma, 'book-d');
    expect(codeOf(await rejectsWith(h.admin.addIdentifier(other, { kind: 'isbn', value: '0756404746' }, 'u')))).toBe('identifier_conflict');
    expect(rev(h)).toBe(r0 + 1);
  });

  it('the state row is created on demand when the migration seed is missing', async () => {
    const h = harness();
    expect(h.prisma.__tables.recommendationGraphState).toHaveLength(0);
    const s = await h.admin.getStatus();
    expect(s.graph_revision).toBe(0);
    expect(h.prisma.__tables.recommendationGraphState).toHaveLength(1);
  });
});

describe('status and export', () => {
  it('status reports revision, published dataset, counts, graph source and every open draft (twins visible)', async () => {
    const h = await live();
    const a: any = await h.service.createDraft(plus(2, 'book-e'), 'u', { label: 'one', summary: 'adds E', base_revision: rev(h) });
    const b: any = await h.service.createDraft(plus(2, 'book-f'), 'u', { label: 'two' });
    const s: any = await h.admin.getStatus();
    expect(s).toMatchObject({
      graph_revision: rev(h), published_wave: 1, graph_source: 'tables', twin_warning: true,
      counts: { nodes_active: 4, nodes_archived: 0, nodes_merged: 0, edges_active: 3, seeds: 1 },
    });
    expect(s.published_dataset_id).toBe(h.prisma.__tables.recommendationDataset[0].id);
    expect(s.drafts.map((d: any) => d.id).sort()).toEqual([a.id, b.id].sort());
    expect(s.drafts.find((d: any) => d.id === a.id)).toMatchObject({ label: 'one', summary: 'adds E', base_revision: rev(h), base_status: 'current', content_hash: a.content_hash });
    expect(s.drafts.find((d: any) => d.id === b.id)).toMatchObject({ base_revision: null, base_status: 'unknown' });
  });

  it('export adds revision, published dataset and merge / archive tombstones while staying a valid dataset', async () => {
    const h = await live();
    const c = uidOf(h.prisma, 'book-c');
    const dUid = uidOf(h.prisma, 'book-d');
    await h.admin.addIdentifier(c, { kind: 'isbn', value: '0756404746' }, 'u');
    await h.admin.merge(c, { loser_id: dUid, acknowledge: true }, 'u');
    // a publish that omits auth-b archives it (explicitly acknowledged)
    const d: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c')] }), 'u');
    await h.admin.resolve(d.id, { import_plan: { ack: { mass_archive: true, stale_base: true } } }, 'u');
    await h.service.publish(d.id, 'u');
    const ex: any = await h.admin.exportGraph();
    expect(ex).toMatchObject({ graph_revision: rev(h), published_dataset_id: d.id, published_wave: 2, schema_version: 1 });
    expect(ex.nodes.find((n: any) => n.id === 'book-c')).toMatchObject({ uid: c, identifiers: [{ kind: 'isbn' }] });
    expect(ex.merged_nodes).toEqual([expect.objectContaining({ uid: dUid, slug: 'book-d', merged_into_id: c, merged_into_slug: 'book-c', retired_slug_aliases: ['book-d'] })]);
    expect(ex.archived_nodes).toEqual([expect.objectContaining({ slug: 'auth-b', archived_in_wave: 2 })]);
    // an existing consumer that only cares about the dataset keys still parses it
    const reparse = h.service.createDraft(ex, 'u');
    await expect(reparse).resolves.toMatchObject({ status: 'draft' });
  });
});

describe('verify after admin edits', () => {
  it('tables mode: a legitimate merge or identifier edit keeps the graph healthy, with the payload comparison informational', async () => {
    const h = await live();
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn', value: '0756404746' }, 'u');
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-d'), acknowledge: true }, 'u');
    const v: any = await h.admin.verify();
    expect(v).toMatchObject({ ok: true, mode: 'tables_integrity', payload_comparison_informational: true, read_model_matches_tables: true, match_index_present: true });
    expect(v.payload_checksum.equal).toBe(false); // the tables moved on from the frozen payload, and that is fine
    expect(v.changes_since_publish).toBeGreaterThan(0);
  });

  it('tables mode still catches real faults: a corrupted read model, a dangling edge', async () => {
    const h = await live();
    h.prisma.__tables.recommendationPublishedGraph.find((g: any) => g.key === 'graph').etag = 'stale';
    expect((await h.admin.verify()).ok).toBe(false);
    const h2 = await live();
    h2.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-d').status = 'archived';
    expect(((await h2.admin.verify()) as any).edges_have_active_endpoints).toBe(false);
    expect((await h2.admin.verify()).ok).toBe(false);
  });

  it('dataset mode (before the cutover) still demands exact parity, so the cutover gate is unchanged', async () => {
    const h = harness();
    await addPublished(h, base());
    await h.admin.backfill(true, 'u');
    expect((await h.admin.verify())).toMatchObject({ ok: true, mode: 'dataset_parity' });
    h.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-c').name = 'Tampered';
    expect((await h.admin.verify()).ok).toBe(false);
  });
});

describe('Backstage MCP tools', () => {
  const build = (h: any, caps = ['recommendations.submit']) => {
    const audit = { log: jest.fn() };
    return buildBackstageServer(
      { id: 'u', session_type: 'backstage', agent_token_id: 't', agent_caps: caps } as any,
      { config: { get: () => 'http://x' }, audit, caps: { can: jest.fn().mockResolvedValue(true) }, recommendations: h.service, graphAdmin: h.admin } as any,
    ) as any;
  };
  const call = (server: any, name: string, args: any = {}) => server._registeredTools[name].handler(args, {});
  const body = (res: any) => JSON.parse(res.content[0].text);

  it('registers the two read-only tools next to submit, and still no publish-like tool', async () => {
    const h = await live();
    const names = Object.keys(build(h)._registeredTools);
    expect(names).toEqual(expect.arrayContaining(['get_recommendation_graph_status', 'export_recommendation_graph', 'submit_recommendation_dataset']));
    expect(names.join()).not.toMatch(/rehears|resolve|publish|merge|flag|backfill|reapply|supersede|restore/);
    expect(build(h)._registeredTools.get_recommendation_graph_status.annotations).toMatchObject({ readOnlyHint: true });
    expect(build(h)._registeredTools.export_recommendation_graph.annotations).toMatchObject({ readOnlyHint: true });
  });

  it('the status and export tools return the live revision, open drafts and tombstones', async () => {
    const h = await live();
    const server = build(h);
    const submitted = body(await call(server, 'submit_recommendation_dataset', { dataset: plus(2), label: 'L', base_revision: rev(h), client_run_id: 'run-1', summary: 's' }));
    expect(submitted).toMatchObject({ status: 'draft', deduplicated: false, base_status: 'current', label: 'L' });
    const again = body(await call(server, 'submit_recommendation_dataset', { dataset: plus(7), base_revision: rev(h) }));
    expect(again).toMatchObject({ id: submitted.id, deduplicated: true });
    const status = body(await call(server, 'get_recommendation_graph_status'));
    expect(status).toMatchObject({ graph_revision: rev(h), drafts: [expect.objectContaining({ id: submitted.id, label: 'L', summary: 's' })] });
    const ex = body(await call(server, 'export_recommendation_graph'));
    expect(ex).toMatchObject({ graph_revision: rev(h), merged_nodes: [], archived_nodes: [] });
    expect(row(h, submitted.id)).toMatchObject({ client_run_id: 'run-1', base_revision: rev(h) });
  });

  it('a bare { dataset } submit is still fully backward compatible', async () => {
    const h = await live();
    const out = body(await call(build(h), 'submit_recommendation_dataset', { dataset: plus(2) }));
    expect(out).toMatchObject({ status: 'draft', label: 'wave 2', base_status: 'unknown' });
  });

  it('hides the read tools from a principal without recommendations.submit', async () => {
    const h = await live();
    const names = Object.keys(build(h, [])._registeredTools);
    expect(names).not.toContain('get_recommendation_graph_status');
    expect(names).not.toContain('export_recommendation_graph');
  });
});

describe('listDatasets', () => {
  it('exposes the versioning fields and the live revision per row', async () => {
    const h = await live();
    const d: any = await h.service.createDraft(plus(2), 'u', { label: 'x', base_revision: rev(h), summary: 'sum' });
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn', value: '0756404746' }, 'u');
    const rows: any[] = await h.service.listDatasets();
    expect(rows.find((r) => r.id === d.id)).toMatchObject({ label: 'x', summary: 'sum', base_revision: rev(h) - 1, graph_revision: rev(h), base_status: 'stale_soft', plan_confirmed: false });
  });
});


describe('shadow apply after a dataset-mode publish honours the archive acknowledgement', () => {
  const w2 = () => ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' })] });
  const datasetModeLive = async () => {
    const h = harness({ source: 'dataset' });
    await addPublished(h, base(), { wave: 1 });
    await h.admin.backfill(true, 'u');
    return h;
  };

  it('unacknowledged: publish still succeeds, the node stays active, the skip is in the report and verify is red', async () => {
    const h = await datasetModeLive();
    const d: any = await h.service.createDraft(w2(), 'u');
    const out: any = await h.service.publish(d.id, 'u');
    expect(out.table_apply).toBe('applied_with_defaults');
    expect(row(h, d.id).status).toBe('published');
    expect(h.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-d').status).toBe('active');
    expect(row(h, d.id).import_report.defaulted_decisions).toContainEqual(expect.objectContaining({ code: 'archive_not_acknowledged', count: 1 }));
    const v: any = await h.admin.verify();
    expect(v.ok).toBe(false); // the tables differ from the published dataset, so the cutover gate stays closed
    expect(v.defaulted_decisions).toBeGreaterThan(0);
  });

  it('acknowledged: the shadow apply archives the node', async () => {
    const h = await datasetModeLive();
    const d: any = await h.service.createDraft(w2(), 'u');
    await h.admin.resolve(d.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    const out: any = await h.service.publish(d.id, 'u');
    expect(out.table_apply).toBe('ok');
    expect(h.prisma.__tables.recommendationNode.find((n: any) => n.slug === 'book-d').status).toBe('archived');
  });
});

describe('createDraft serialisation', () => {
  it('takes the draft-creation advisory lock before the dedup lookup, in the same transaction', async () => {
    const h = harness({ source: 'tables' });
    h.prisma.$executeRaw.mockClear();
    await h.service.createDraft(plus(2), 'u');
    const sql = h.prisma.$executeRaw.mock.calls.map((c: any[]) => (c[0] as string[]).join(''));
    expect(sql.some((q: string) => q.includes("hashtext('recommendations_draft_create')"))).toBe(true);
  });
});
