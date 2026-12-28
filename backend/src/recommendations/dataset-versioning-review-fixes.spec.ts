import { addPublished, codeOf, harness, rejectsWith } from './__testing__/harness';
import { ds, edge, node, uidOf } from './__testing__/builders';
import { emptyImportPlan } from './identity/import-plan';
import { fieldValueHash, planApply } from './identity/plan-apply';
import { loadState } from './identity/db-state';
import { planAdminFieldMerge } from './identity/merge-fields';

/** Review fixes for dataset versioning Phase B: decision binding, restore order, merges with admin edits, export privacy. */

const base = (wave = 1, over: Record<string, unknown> = {}) =>
  ds({
    wave,
    seeds: ['rev-a'],
    nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c', 'book', over), node('book-d')],
    edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
  });
const rev = (h: any) => h.prisma.__tables.recommendationGraphState[0]?.revision ?? 0;
const dbNode = (h: any, slug: string) => h.prisma.__tables.recommendationNode.find((n: any) => n.slug === slug);
const row = (h: any, id: string) => h.prisma.__tables.recommendationDataset.find((r: any) => r.id === id);

async function liveTables() {
  const h = harness({ source: 'tables' });
  const pub = await addPublished(h, base(), { wave: 1 });
  await h.admin.backfill(true, 'u');
  return { h, pubId: pub.id as string };
}
const edit = (h: any, slug: string, fields: Record<string, unknown>) =>
  h.admin.editNodeFields(uidOf(h.prisma, slug), { expected_version: dbNode(h, slug).edit_version, fields }, 'admin-1');
const decide = (plan: any, slug: string, choices: Record<string, 'keep_admin' | 'accept_incoming'>) => ({
  [slug]: {
    field_conflicts: Object.fromEntries(
      Object.entries(choices).map(([field, choice]) => {
        const c = plan.field_conflicts.find((x: any) => x.slug === slug && x.field === field);
        return [field, { choice, admin_hash: c.admin_hash, incoming_hash: c.incoming_hash }];
      }),
    ),
  },
});

describe('1. field-conflict decisions are bound to the values the operator reviewed', () => {
  it('a later admin edit of the same field reopens the conflict instead of being overwritten by the earlier accept_incoming', async () => {
    const { h } = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin v1' });
    const d: any = await h.service.createDraft(base(2, { public_note: 'dataset words' }), 'u', { base_revision: rev(h) });
    await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', { public_note: 'accept_incoming' }) } }, 'u');
    // the decision resolves the conflict now ...
    expect((await h.admin.plan(d.id)).apply_plan.blocking_items.filter((b: any) => b.code === 'field_conflict')).toEqual([]);
    expect((await h.admin.plan(d.id)).apply_plan.field_conflicts[0]).toMatchObject({ field: 'public_note', choice: 'accept_incoming', decision_stale: false });
    // ... until the admin edits the same field again
    await edit(h, 'book-c', { public_note: 'admin v2' });
    const plan: any = (await h.admin.plan(d.id)).apply_plan;
    expect(plan.blocking_items).toEqual([expect.objectContaining({ code: 'field_conflict', slug: 'book-c', fields: [expect.objectContaining({ field: 'public_note', admin_value: 'admin v2', incoming_value: 'dataset words', decision_stale: true })] })]);
    expect(plan.field_conflicts[0]).toMatchObject({ choice: null, decision_stale: true });
    // acknowledging the (generic) stale base with the old decision is not enough: publish stays blocked, the admin value survives
    expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('stale_base_ack_required');
    const stored = (await h.admin.plan(d.id)).import_plan;
    await h.admin.resolve(d.id, { import_plan: { nodes: stored.nodes, ack: { ...stored.ack, stale_base: true } } }, 'u');
    expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('plan_blocked');
    expect(dbNode(h, 'book-c').public_note).toBe('admin v2');
  });

  it('a decision made for the current values still applies, in both directions, at publish', async () => {
    const { h } = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin', tone: 'wry' });
    const d: any = await h.service.createDraft(base(2, { public_note: 'dataset', tone: 'warm' }), 'u', { base_revision: rev(h) });
    await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', { public_note: 'accept_incoming', tone: 'keep_admin' }) } }, 'u');
    await h.service.publish(d.id, 'u');
    expect(dbNode(h, 'book-c').public_note).toBe('dataset');
    expect(dbNode(h, 'book-c').metadata.tone).toBe('wry');
  });

  it('an admin edit that lands between review and publish blocks the publish (hashes are re-checked inside the transaction)', async () => {
    const { h } = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin' });
    const d: any = await h.service.createDraft(base(2, { public_note: 'dataset' }), 'u', { base_revision: rev(h) });
    await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', { public_note: 'accept_incoming' }), ack: { stale_base: true } } }, 'u');
    await edit(h, 'book-c', { public_note: 'edited meanwhile' });
    await rejectsWith(h.service.publish(d.id, 'u'));
    expect(dbNode(h, 'book-c').public_note).toBe('edited meanwhile');
  });

  it('reapply and backfill of a published dataset keep a later admin edit, even with an old accept_incoming decision stored', async () => {
    const { h } = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin v1' });
    const d: any = await h.service.createDraft(base(2, { public_note: 'dataset words' }), 'u', { base_revision: rev(h) });
    await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', { public_note: 'accept_incoming' }) } }, 'u');
    await h.service.publish(d.id, 'u');
    expect(dbNode(h, 'book-c').public_note).toBe('dataset words');
    await edit(h, 'book-c', { public_note: 'admin later' });
    const out: any = await h.admin.reapply(d.id, 'u');
    expect(out.table_apply).toMatch(/ok|applied_with_defaults/);
    expect(dbNode(h, 'book-c')).toMatchObject({ public_note: 'admin later' });
    expect(dbNode(h, 'book-c').field_provenance.public_note.source).toBe('admin');
    await h.admin.backfill(true, 'u');
    expect(dbNode(h, 'book-c').public_note).toBe('admin later');
    expect((await h.admin.verify()).ok).toBe(true);
  });

  it('planApply with keepAdminFields ignores even a hash-matching decision and never blocks', async () => {
    const { h } = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin' });
    const snap = base(2, { public_note: 'dataset' });
    const state = await loadState(h.prisma);
    const first = planApply({ dataset: snap, state, mode: 'strict' });
    const c = first.field_conflicts[0];
    const stored = { ...emptyImportPlan(), nodes: { 'book-c': { field_conflicts: { public_note: { choice: 'accept_incoming' as const, admin_hash: c.admin_hash, incoming_hash: c.incoming_hash } } } } };
    const bound = planApply({ dataset: snap, state, mode: 'strict', importPlan: stored });
    expect(bound.blocking_items.filter((b) => b.code === 'field_conflict')).toEqual([]);
    expect(bound.updates.find((u) => u.id === uidOf(h.prisma, 'book-c'))?.patch.public_note).toBe('dataset');
    const kept = planApply({ dataset: snap, state, mode: 'strict', importPlan: stored, keepAdminFields: true });
    expect(kept.blocking_items.filter((b) => b.code === 'field_conflict')).toEqual([]);
    expect(kept.updates.find((u) => u.id === uidOf(h.prisma, 'book-c'))?.patch.public_note).toBeUndefined();
    expect(kept.defaulted).toEqual([]);
    expect(kept.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'admin_field_kept', slug: 'book-c' })]));
  });

  it('a decision carried to a superseding draft applies only when the incoming value is the same', async () => {
    const { h } = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin' });
    const d: any = await h.service.createDraft(base(2, { public_note: 'v1' }), 'u', { base_revision: rev(h) });
    await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', { public_note: 'accept_incoming' }) } }, 'u');
    const sameIncoming: any = await h.service.createDraft(base(2, { public_note: 'v1', hop: 1 }), 'u', { supersedes_draft_id: d.id, base_revision: rev(h) });
    expect((await h.admin.plan(sameIncoming.id)).apply_plan.field_conflicts[0]).toMatchObject({ choice: 'accept_incoming' });
    const differentIncoming: any = await h.service.createDraft(base(2, { public_note: 'v2' }), 'u', { supersedes_draft_id: sameIncoming.id, base_revision: rev(h) });
    const plan: any = (await h.admin.plan(differentIncoming.id)).apply_plan;
    expect(plan.field_conflicts[0]).toMatchObject({ choice: null, decision_stale: true, incoming_value: 'v2' });
    expect(plan.blocking_items.map((b: any) => b.code)).toContain('field_conflict');
  });

  it('hashes are over canonical values (null and undefined agree)', () => {
    expect(fieldValueHash(null)).toBe(fieldValueHash(undefined));
    expect(fieldValueHash('a')).not.toBe(fieldValueHash('b'));
  });
});

describe('4. restoring a dataset that lists a merged loser BEFORE its survivor keeps the survivor\'s own content', () => {
  it.each([['loser first', true], ['survivor first', false]])('%s', async (_n, loserFirst) => {
    const h = harness({ source: 'tables' });
    const survivor = node('book-c', 'book', { public_note: 'survivor note' });
    const loser = node('book-dup', 'book', { name: 'Book Dup', author: 'Other Author', public_note: 'loser note' });
    const w1 = ds({ wave: 1, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), ...(loserFirst ? [loser, survivor] : [survivor, loser])], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'rev-a', 'book-dup')] });
    const first = await addPublished(h, w1, { wave: 1 });
    await h.admin.backfill(true, 'u');
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-dup'), acknowledge: true }, 'u');
    const d2: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c', 'book', { public_note: 'newer live note' })], edges: [edge('e1', 'rev-a', 'book-c')] }), 'u', { base_revision: rev(h) });
    await h.admin.resolve(d2.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    await h.service.publish(d2.id, 'u');
    expect(dbNode(h, 'book-c').public_note).toBe('newer live note');
    const res: any = await h.service.restoreDataset(first.id, 'u');
    await h.admin.resolve(res.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    await h.service.publish(res.id, 'u');
    expect(dbNode(h, 'book-c').public_note).toBe('survivor note'); // never the loser's content
    expect(h.prisma.__tables.recommendationNode.filter((n: any) => n.status === 'merged')).toHaveLength(1);
    expect(h.prisma.__tables.recommendationNodeSlugAlias.some((a: any) => a.slug === 'book-dup' && a.node_id === dbNode(h, 'book-c').id)).toBe(true);
  });
});

describe('5. merging a node with admin-edited fields never loses them silently', () => {
  async function pair() {
    const h = harness({ source: 'tables' });
    await addPublished(h, ds({ wave: 1, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c'), node('book-dup', 'book', { name: 'Book Dup', author: 'Other Author' })], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'rev-a', 'book-dup')] }), { wave: 1 });
    await h.admin.backfill(true, 'u');
    return h;
  }
  const mergeDup = (h: any, extra: Record<string, unknown> = {}) =>
    h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-dup'), acknowledge: true, ...extra }, 'u');

  it('manual merge: the loser\'s admin edits transfer to a survivor that has none, with provenance, and are audited', async () => {
    const h = await pair();
    await edit(h, 'book-dup', { public_note: 'hand written', tone: 'wry' });
    const lp = dbNode(h, 'book-dup').field_provenance.public_note;
    const v = dbNode(h, 'book-c').edit_version;
    const res: any = await mergeDup(h);
    expect(res.admin_fields_transferred.sort()).toEqual(['public_note', 'tone']);
    expect(res.admin_fields_dropped).toEqual([]);
    expect(dbNode(h, 'book-c')).toMatchObject({ public_note: 'hand written', edit_version: v + 1 });
    expect(dbNode(h, 'book-c').metadata.tone).toBe('wry');
    expect(dbNode(h, 'book-c').field_provenance.public_note).toEqual(lp);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.node_merged', metadata: expect.objectContaining({ admin_fields_transferred: expect.arrayContaining(['public_note', 'tone']) }) }));
    // and the transferred value is protected from a later dataset like any admin edit
    const d: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c', 'book', { public_note: 'dataset' })], edges: [edge('e1', 'rev-a', 'book-c')] }), 'u', { base_revision: rev(h) });
    expect(d.apply_plan.blocking_items.map((b: any) => b.code)).toContain('field_conflict');
  });

  it('manual merge: conflicting admin edits on both need an explicit acknowledgement; nothing is written without it', async () => {
    const h = await pair();
    await edit(h, 'book-dup', { public_note: 'loser words' });
    await edit(h, 'book-c', { public_note: 'survivor words' });
    const r0 = rev(h);
    const err: any = await rejectsWith(mergeDup(h));
    expect([err.getStatus(), codeOf(err)]).toEqual([409, 'merge_admin_fields_conflict']);
    expect(err.getResponse().dropped).toEqual([{ field: 'public_note', loser_value: 'loser words', survivor_value: 'survivor words' }]);
    expect(dbNode(h, 'book-dup').status).toBe('active');
    expect(rev(h)).toBe(r0);
    const res: any = await mergeDup(h, { acknowledge_admin_fields: true });
    expect(res.admin_fields_dropped).toEqual([{ field: 'public_note', loser_value: 'loser words', survivor_value: 'survivor words' }]);
    expect(dbNode(h, 'book-c').public_note).toBe('survivor words');
    const audit = h.audit.log.mock.calls.map((c: any[]) => c[0]).find((e: any) => e.event_type === 'recommendations.node_merged');
    expect(audit.metadata.admin_fields_dropped).toEqual([{ field: 'public_note', loser_value: 'loser words', survivor_value: 'survivor words' }]);
  });

  it('equal values, or fields the loser never had admin-edited, need no acknowledgement', async () => {
    const h = await pair();
    await edit(h, 'book-dup', { public_note: 'same' });
    await edit(h, 'book-c', { public_note: 'same' });
    const res: any = await mergeDup(h);
    expect(res.admin_fields_transferred).toEqual([]);
    expect(res.admin_fields_dropped).toEqual([]);
  });

  it('dataset-declared merge: the blocking item shows the loser\'s admin fields; once acknowledged they transfer', async () => {
    const h = await pair();
    await edit(h, 'book-dup', { public_note: 'hand written' });
    const snap = ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c', 'book', { merges: ['book-dup'] })], edges: [edge('e1', 'rev-a', 'book-c')] });
    const d: any = await h.service.createDraft(snap, 'u', { base_revision: rev(h) });
    const item = d.apply_plan.blocking_items.find((b: any) => b.code === 'merge_requires_ack');
    expect(item.loser_admin_fields).toEqual([{ field: 'public_note', loser_value: 'hand written', outcome: 'transferred' }]);
    await h.admin.resolve(d.id, { import_plan: { ack: { merges: ['book-dup'] } } }, 'u');
    const plan: any = (await h.admin.plan(d.id)).apply_plan;
    expect(plan.warnings.map((w: any) => w.code)).toContain('merge_admin_fields');
    await h.service.publish(d.id, 'u');
    expect(dbNode(h, 'book-c').public_note).toBe('hand written');
    expect(dbNode(h, 'book-c').field_provenance.public_note.source).toBe('admin');
  });

  it('dataset-declared merge with conflicting admin edits reports the dropped value in the review item', async () => {
    const h = await pair();
    await edit(h, 'book-dup', { hop: 3 });
    await edit(h, 'book-c', { hop: 2 });
    const snap = ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c', 'book', { merges: ['book-dup'], hop: 2 })], edges: [edge('e1', 'rev-a', 'book-c')] });
    const d: any = await h.service.createDraft(snap, 'u', { base_revision: rev(h) });
    expect(d.apply_plan.blocking_items.find((b: any) => b.code === 'merge_requires_ack').loser_admin_fields).toEqual([{ field: 'hop', loser_value: 3, survivor_value: 2, outcome: 'dropped' }]);
  });

  it('planAdminFieldMerge: pure rules', () => {
    const p = (v: Record<string, any>) => ({ field_provenance: Object.fromEntries(Object.keys(v).map((k) => [k, { source: 'admin' }])), ...v });
    expect(planAdminFieldMerge(null, p({ hop: 3 }) as any).transfer).toHaveLength(1);
    expect(planAdminFieldMerge({ hop: 1, field_provenance: {} }, p({ hop: 3 }) as any).transfer).toHaveLength(1);
    expect(planAdminFieldMerge({ hop: 3, field_provenance: {} }, p({ hop: 3 }) as any)).toEqual({ transfer: [], dropped: [] });
    expect(planAdminFieldMerge(p({ hop: 1 }) as any, p({ hop: 3 }) as any).dropped).toEqual([{ field: 'hop', loser_value: 3, survivor_value: 1 }]);
    expect(planAdminFieldMerge({ hop: 1, field_provenance: {} }, { hop: 3, field_provenance: { hop: { source: 'dataset' } } } as any)).toEqual({ transfer: [], dropped: [] });
  });
});

describe('7. the agent-facing export omits internal user ids from provenance', () => {
  it('keeps source, time and revision; the admin export keeps `by`', async () => {
    const { h } = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin words' });
    const full: any = await h.admin.exportGraph();
    expect(full.nodes.find((n: any) => n.id === 'book-c').field_provenance.public_note).toMatchObject({ source: 'admin', by: 'admin-1' });
    const redacted: any = await h.admin.exportGraph({ redactUserIds: true });
    const p = redacted.nodes.find((n: any) => n.id === 'book-c').field_provenance.public_note;
    expect(p).toMatchObject({ source: 'admin', revision: expect.any(Number), at: expect.any(String) });
    expect(p).not.toHaveProperty('by');
    expect(JSON.stringify(redacted)).not.toContain('admin-1');
    // the stored row is untouched
    expect(dbNode(h, 'book-c').field_provenance.public_note.by).toBe('admin-1');
  });

  it('the Backstage MCP export tool requests the redacted form', () => {
    const src = require('fs').readFileSync(require.resolve('../agent/backstage-tools'), 'utf8');
    expect(src).toContain('exportGraph({ redactUserIds: true })');
  });
});
