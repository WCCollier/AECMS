import * as fs from 'fs';
import { addPublished, addRow, codeOf, harness, rejectsWith } from './__testing__/harness';
import { ds, edge, node, uidOf } from './__testing__/builders';
import { parseDataset } from './dataset.schema';
import { archiveThreshold } from './identity/plan-apply';
import { RecommendationsService, assertRestorable, lineageOf } from './recommendations.service';
import { planApply } from './identity/plan-apply';
import { loadState } from './identity/db-state';
import { buildBackstageServer } from '../agent/backstage-tools';
import { RecommendationsController } from './recommendations.controller';

/** Dataset versioning, Phase B: restore, node field editor + provenance, tombstone diff, stale-aware archive thresholds. */

const base = (wave = 1) =>
  ds({
    wave,
    seeds: ['rev-a'],
    nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c'), node('book-d')],
    edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
  });
const plus = (slug = 'book-e', wave = 2) =>
  ds({ wave, seeds: ['rev-a'], nodes: [...base().nodes, node(slug, 'book')], edges: [...base().edges, edge(`x-${slug}`, 'rev-a', slug)] });

const rev = (h: any) => h.prisma.__tables.recommendationGraphState[0]?.revision ?? 0;
const row = (h: any, id: string) => h.prisma.__tables.recommendationDataset.find((r: any) => r.id === id);
const dbNode = (h: any, slug: string) => h.prisma.__tables.recommendationNode.find((n: any) => n.slug === slug);

/** Tables mode, wave 1 (`base`) published and backfilled, then wave 2 (`plus`) published: wave 1's row is ARCHIVED. */
async function withArchived() {
  const h = harness({ source: 'tables' });
  const first = await addPublished(h, base(), { wave: 1, published_revision: null });
  await h.admin.backfill(true, 'u');
  const d2: any = await h.service.createDraft(plus('book-e'), 'u', { base_revision: rev(h) });
  await h.service.publish(d2.id, 'u');
  return { h, archivedId: first.id as string, liveId: d2.id as string };
}

/** A field_conflicts decision bound to the values the plan showed (what the review UI sends). */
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

describe('restore: forward-only rollback with lineage', () => {
  it('creates a NEW draft copy with lineage, based on the CURRENT graph revision, without touching the archived row', async () => {
    const { h, archivedId } = await withArchived();
    const before = structuredClone(row(h, archivedId));
    expect(before.status).toBe('archived');
    const res: any = await h.service.restoreDataset(archivedId, 'owner');
    expect(res).toMatchObject({
      status: 'draft', deduplicated: false, restores_dataset_id: archivedId, restores_revision: null, base_revision: rev(h), base_status: 'current',
    });
    expect(res.id).not.toBe(archivedId);
    const draft = row(h, res.id);
    expect(draft).toMatchObject({ status: 'draft', restores_dataset_id: archivedId, base_revision: rev(h), created_by: 'owner', import_plan: null, import_report: null, applied_at: null });
    expect(draft.payload).toEqual(before.payload);
    expect(draft.label).toMatch(/^restore of/);
    expect(row(h, archivedId)).toEqual(before); // never mutated
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'recommendations.dataset_restored', resource_id: res.id, user_id: 'owner',
      metadata: expect.objectContaining({ restores_dataset_id: archivedId, base_revision: rev(h) }),
    }));
  });

  it('its plan is a diff against TODAY\'s live graph: the node the newer dataset added would be archived, and that needs an acknowledgement', async () => {
    const { h, archivedId } = await withArchived();
    const res: any = await h.service.restoreDataset(archivedId, 'owner');
    expect(res.apply_plan.summary.archived).toBe(1);
    expect(res.apply_plan.blocking_items).toEqual([expect.objectContaining({ code: 'mass_archive', archive_count: 1, sample: ['book-e'] })]);
    expect(res.apply_plan.tombstones.nodes_archived).toEqual([expect.objectContaining({ slug: 'book-e' })]);
    const err = await rejectsWith(h.service.publish(res.id, 'owner'));
    expect(codeOf(err)).toBe('plan_blocked');
  });

  it('publishing a restore draft assigns the next server wave and a new graph revision; lineage is on the publish audit event and response', async () => {
    const { h, archivedId, liveId } = await withArchived();
    const waveBefore = row(h, liveId).wave;
    const revBefore = rev(h);
    const res: any = await h.service.restoreDataset(archivedId, 'owner');
    await h.admin.resolve(res.id, { import_plan: { ack: { mass_archive: true } } }, 'owner');
    const out: any = await h.service.publish(res.id, 'owner');
    expect(out).toMatchObject({ status: 'published', wave: waveBefore + 1, restores_dataset_id: archivedId });
    expect(out.published_revision).toBeGreaterThan(revBefore);
    expect(row(h, res.id)).toMatchObject({ status: 'published', published_revision: out.published_revision });
    expect(row(h, liveId).status).toBe('archived'); // the previous live dataset is archived, history is kept
    expect(row(h, archivedId).status).toBe('archived'); // the restored source stays archived history
    expect(dbNode(h, 'book-e').status).toBe('archived');
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'recommendations.dataset_published', resource_id: res.id,
      metadata: expect.objectContaining({ restores_dataset_id: archivedId, wave: waveBefore + 1 }),
    }));
  });

  it('the published audit event of an ordinary draft carries no lineage', async () => {
    const { h, liveId } = await withArchived();
    const ev = h.audit.log.mock.calls.map((c: any[]) => c[0]).find((e: any) => e.event_type === 'recommendations.dataset_published' && e.resource_id === liveId);
    expect(ev.metadata).not.toHaveProperty('restores_dataset_id');
  });

  it('keeps the legacy archived dataset\'s null published_revision as null lineage, and records the source revision when it has one', async () => {
    const { h, archivedId, liveId } = await withArchived();
    expect((await h.service.restoreDataset(archivedId, 'u') as any).restores_revision).toBeNull();
    row(h, liveId).status = 'archived';
    row(h, liveId).published_revision = 7;
    const other: any = await h.service.restoreDataset(liveId, 'u');
    expect(other).toMatchObject({ restores_dataset_id: liveId, restores_revision: 7 });
    expect(row(h, other.id).restores_revision).toBe(7);
  });

  it('rejects the live dataset, drafts, superseded drafts and unknown ids with clear errors', async () => {
    const { h, liveId } = await withArchived();
    const draft: any = await h.service.createDraft(plus('book-f', 3), 'u');
    const sup = await addRow(h, plus('book-g', 4), { status: 'superseded' });
    const e1: any = await rejectsWith(h.service.restoreDataset(liveId, 'u'));
    expect([e1.getStatus(), codeOf(e1)]).toEqual([409, 'restore_published']);
    const e2: any = await rejectsWith(h.service.restoreDataset(draft.id, 'u'));
    expect([e2.getStatus(), codeOf(e2)]).toEqual([409, 'restore_draft']);
    const e3: any = await rejectsWith(h.service.restoreDataset(sup.id, 'u'));
    expect([e3.getStatus(), codeOf(e3)]).toEqual([409, 'restore_superseded']);
    const e4: any = await rejectsWith(h.service.restoreDataset('does-not-exist', 'u'));
    expect(e4.getStatus()).toBe(404);
    expect(() => assertRestorable('weird')).toThrow();
    expect(h.prisma.__tables.recommendationDataset.filter((r: any) => r.restores_dataset_id)).toHaveLength(0);
  });

  it('fails cleanly (422) when a legacy archived payload no longer validates, creating nothing', async () => {
    const h = harness({ source: 'tables' });
    const bad = await h.prisma.recommendationDataset.create({ data: { wave: 1, generated_at: new Date(), status: 'archived', payload: { schema_version: 1, nodes: 'nope' } } });
    const before = h.prisma.__tables.recommendationDataset.length;
    const err: any = await rejectsWith(h.service.restoreDataset(bad.id, 'u'));
    expect([err.getStatus(), codeOf(err)]).toEqual([422, 'restore_payload_invalid']);
    expect(err.getResponse().errors.length).toBeGreaterThan(0);
    expect(h.prisma.__tables.recommendationDataset).toHaveLength(before);
  });

  it('is idempotent: repeating the request returns the same open restore draft (and says when its base went stale)', async () => {
    const { h, archivedId } = await withArchived();
    const a: any = await h.service.restoreDataset(archivedId, 'u');
    const b: any = await h.service.restoreDataset(archivedId, 'u');
    expect(b).toMatchObject({ id: a.id, deduplicated: true });
    expect(h.prisma.__tables.recommendationDataset.filter((r: any) => r.restores_dataset_id === archivedId)).toHaveLength(1);
    expect(h.audit.log.mock.calls.filter((c: any[]) => c[0].event_type === 'recommendations.dataset_restored')).toHaveLength(1);
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn13', value: '9780306406157' }, 'u'); // graph moves on
    const c: any = await h.service.restoreDataset(archivedId, 'u');
    expect(c).toMatchObject({ id: a.id, deduplicated: true, base_status: 'stale_soft' });
    expect(c.warnings.join(' ')).toMatch(/delete it and restore again/);
  });

  it('after the open restore draft is deleted, a new restore draft is created on the new base', async () => {
    const { h, archivedId } = await withArchived();
    const a: any = await h.service.restoreDataset(archivedId, 'u');
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn13', value: '9780306406157' }, 'u');
    await h.service.deleteDraft(a.id, 'u');
    const b: any = await h.service.restoreDataset(archivedId, 'u');
    expect(b.id).not.toBe(a.id);
    expect(b).toMatchObject({ deduplicated: false, base_status: 'current', base_revision: rev(h) });
  });

  it('content-hash dedup cannot swallow the lineage, nor hand an ordinary upload a restore draft (and vice versa)', async () => {
    const { h, archivedId } = await withArchived();
    // an ordinary draft with exactly the archived content exists first
    const ordinary: any = await h.service.createDraft(base(9), 'u', { base_revision: 0, label: 'ordinary' });
    expect(ordinary.deduplicated).toBe(false);
    const restore: any = await h.service.restoreDataset(archivedId, 'u');
    expect(restore.id).not.toBe(ordinary.id); // the restore did not return the unrelated ordinary draft
    expect(row(h, restore.id).restores_dataset_id).toBe(archivedId);
    expect(row(h, ordinary.id).restores_dataset_id ?? null).toBeNull();
    // an identical upload dedups into the ORDINARY draft, never into the restore draft (which would swap its base for a newer one)
    const again: any = await h.service.createDraft(base(10), 'u', { base_revision: 0 });
    expect(again).toMatchObject({ id: ordinary.id, deduplicated: true });
    // with the ordinary one gone, an identical upload gets its own draft, not the restore draft
    await h.service.deleteDraft(ordinary.id, 'u');
    const fresh: any = await h.service.createDraft(base(11), 'u', { base_revision: 0 });
    expect(fresh.id).not.toBe(restore.id);
    expect(fresh.deduplicated).toBe(false);
    expect(row(h, fresh.id)).toMatchObject({ base_revision: 0 });
  });

  it('a stale restore draft is guarded like any draft: a competing publish blocks it, a merge needs the acknowledgement', async () => {
    const { h, archivedId } = await withArchived();
    const res: any = await h.service.restoreDataset(archivedId, 'u');
    await h.admin.resolve(res.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    // an unrelated admin edit after the restore -> soft stale
    await h.admin.addIdentifier(uidOf(h.prisma, 'book-c'), { kind: 'isbn13', value: '9780306406157' }, 'u');
    const soft = await rejectsWith(h.service.publish(res.id, 'u'));
    expect(codeOf(soft)).toBe('stale_base_ack_required');
    await h.admin.resolve(res.id, { import_plan: { ack: { mass_archive: true, stale_base: true } } }, 'u');
    // a competing publish -> hard stale, nothing overrides it
    const other: any = await h.service.createDraft(plus('book-z', 5), 'u', { base_revision: rev(h) });
    await h.admin.resolve(other.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    await h.service.publish(other.id, 'u');
    const hard = await rejectsWith(h.service.publish(res.id, 'u'));
    expect(codeOf(hard)).toBe('stale_base');
  });

  it('never un-merges: a node merged since resolves to the survivor, is listed in the plan, and the loser stays merged', async () => {
    const h = harness({ source: 'tables' });
    const withDup = ds({ wave: 1, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c'), node('book-dup', 'book', { name: 'Book Dup', author: 'Other Author' })], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'rev-a', 'book-dup')] });
    const first = await addPublished(h, withDup, { wave: 1 });
    await h.admin.backfill(true, 'u');
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: uidOf(h.prisma, 'book-dup'), acknowledge: true }, 'u');
    const d2: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c')] }), 'u', { base_revision: rev(h) });
    await h.admin.resolve(d2.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    await h.service.publish(d2.id, 'u');
    expect(row(h, first.id).status).toBe('archived');
    const loserBefore = structuredClone(h.prisma.__tables.recommendationNode.filter((n: any) => n.status === 'merged'));
    expect(loserBefore).toHaveLength(1);
    const res: any = await h.service.restoreDataset(first.id, 'u');
    expect(res.apply_plan.tombstones.merged_resolved).toEqual([expect.objectContaining({ slug: 'book-dup', via: 'alias', survivor: expect.objectContaining({ slug: 'book-c' }) })]);
    expect(res.warnings.join(' ')).toMatch(/cannot be undone/);
    expect(res.warnings.join(' ')).toMatch(/1 node in this version were merged since|1 node/);
    await h.admin.resolve(res.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    await h.service.publish(res.id, 'u');
    expect(h.prisma.__tables.recommendationNode.filter((n: any) => n.status === 'merged')).toEqual(loserBefore); // still merged, FKs intact
    expect(h.prisma.__tables.recommendationNode.filter((n: any) => n.slug.startsWith('book-dup') && n.status === 'active')).toHaveLength(0);
  });

  it('a later upload that supersedes the restore draft retires it (history kept, lineage on it); a new restore request makes a fresh draft', async () => {
    const { h, archivedId } = await withArchived();
    const r1: any = await h.service.restoreDataset(archivedId, 'u');
    const up: any = await h.service.createDraft(plus('book-q', 7), 'u', { supersedes_draft_id: r1.id, base_revision: rev(h) });
    expect(up.superseded_draft_id).toBe(r1.id);
    expect(row(h, r1.id)).toMatchObject({ status: 'superseded', restores_dataset_id: archivedId });
    expect(row(h, up.id)).toMatchObject({ status: 'draft', supersedes_id: r1.id });
    expect(row(h, up.id).restores_dataset_id ?? null).toBeNull(); // the successor is the uploader's content, not a restore
    expect(codeOf(await rejectsWith(h.service.publish(r1.id, 'u')))).toBe('draft_superseded');
    const r2: any = await h.service.restoreDataset(archivedId, 'u');
    expect(r2).toMatchObject({ deduplicated: false });
    expect(r2.id).not.toBe(r1.id);
  });

  it('the archived row can still never be published directly (Decision 3), before or after a restore', async () => {
    const { h, archivedId } = await withArchived();
    expect(codeOf(await rejectsWith(h.service.publish(archivedId, 'u')))).toBe('archived_not_publishable');
    await h.service.restoreDataset(archivedId, 'u');
    expect(codeOf(await rejectsWith(h.service.publish(archivedId, 'u')))).toBe('archived_not_publishable');
  });

  it('concurrent restore requests produce at most one draft when serialised, and the lineage lookup is the key', async () => {
    const { h, archivedId } = await withArchived();
    const first = await h.service.restoreDataset(archivedId, 'u');
    const rest = await Promise.all([h.service.restoreDataset(archivedId, 'u'), h.service.restoreDataset(archivedId, 'u')]);
    expect(new Set([first.id, ...rest.map((r: any) => r.id)]).size).toBe(1);
  });

  it('lineageOf is empty for an ordinary row', () => {
    expect(lineageOf({})).toEqual({});
    expect(lineageOf({ restores_dataset_id: 'x', restores_revision: 3 })).toEqual({ restores_dataset_id: 'x', restores_revision: 3 });
  });

  it('listing shows the lineage on the restore draft and plan() returns it (GET .../plan keeps { dataset_id, import_plan, apply_plan })', async () => {
    const { h, archivedId } = await withArchived();
    const r: any = await h.service.restoreDataset(archivedId, 'u');
    const list: any[] = await h.service.listDatasets();
    expect(list.find((d) => d.id === r.id)).toMatchObject({ restores_dataset_id: archivedId, restores_revision: null, base_status: 'current' });
    const plan: any = await h.admin.plan(r.id);
    expect(Object.keys(plan)).toEqual(expect.arrayContaining(['dataset_id', 'import_plan', 'apply_plan']));
    expect(plan.lineage).toEqual({ restores_dataset_id: archivedId, restores_revision: null });
    expect(((await h.admin.getStatus()) as any).drafts.find((d: any) => d.id === r.id).restores_dataset_id).toBe(archivedId);
  });

  it('works without a graph engine (no base to capture): base_revision stays null', async () => {
    const h = harness({ source: 'tables' });
    const arch = await addRow(h, base(), { status: 'archived' });
    const bare = new RecommendationsService(h.prisma, h.audit, { send: jest.fn() } as any);
    const r: any = await bare.restoreDataset(arch.id, 'u');
    expect(r).toMatchObject({ base_revision: null, base_status: 'unknown', apply_plan: null });
  });
});

describe('restore authorization', () => {
  const caps = (name: string) => Reflect.getMetadata('requires_capability', (RecommendationsController.prototype as any)[name]);
  const guards = (name: string) => (Reflect.getMetadata('__guards__', (RecommendationsController.prototype as any)[name]) ?? []).map((g: any) => g.name);
  it.each(['restore', 'editFields'])('%s needs a backstage session and recommendations.publish', (name) => {
    expect(guards(name)).toEqual(['JwtAuthGuard', 'BackstageGuard', 'CapabilityGuard']);
    expect(JSON.stringify(caps(name) ?? Reflect.getMetadataKeys((RecommendationsController.prototype as any)[name]))).toMatch(/recommendations\.publish|capab/i);
  });
  it('delegates to the service with the caller id', async () => {
    const restoreDataset = jest.fn().mockResolvedValue({ id: 'n' });
    const editNodeFields = jest.fn().mockResolvedValue({ changed: [] });
    const c = new RecommendationsController({ restoreDataset } as any, {} as any, {} as any, { editNodeFields } as any);
    await c.restore('arch', { user: { id: 'owner' } });
    expect(restoreDataset).toHaveBeenCalledWith('arch', 'owner');
    await c.editFields('n1', { expected_version: 0, fields: { hop: 2 } }, { user: { id: 'owner' } });
    expect(editNodeFields).toHaveBeenCalledWith('n1', { expected_version: 0, fields: { hop: 2 } }, 'owner');
  });
});

describe('node field editor with per-field provenance', () => {
  async function liveTables() {
    const h = harness({ source: 'tables' });
    await addPublished(h, base(), { wave: 1 });
    await h.admin.backfill(true, 'u');
    return h;
  }
  const edit = (h: any, slug: string, fields: Record<string, unknown>, expected = dbNode(h, slug).edit_version) =>
    h.admin.editNodeFields(uidOf(h.prisma, slug), { expected_version: expected, fields }, 'admin-1');

  it('writes the fields, stamps admin provenance (who, when, revision), bumps revision + version, refreshes the read model and audits', async () => {
    const h = await liveTables();
    const r0 = rev(h);
    const res: any = await edit(h, 'book-c', { public_note: 'Edited by hand', tone: 'wry', hop: 3, url: 'https://example.org/c' });
    expect(res.changed.sort()).toEqual(['hop', 'public_note', 'tone', 'url']);
    expect(res.graph_revision).toBe(r0 + 1);
    expect(rev(h)).toBe(r0 + 1);
    const n = dbNode(h, 'book-c');
    expect(n).toMatchObject({ public_note: 'Edited by hand', hop: 3, url: 'https://example.org/c', edit_version: 1 });
    expect(n.metadata.tone).toBe('wry');
    expect(n.field_provenance.public_note).toMatchObject({ source: 'admin', by: 'admin-1', revision: r0 + 1 });
    expect(Date.parse(n.field_provenance.public_note.at)).not.toBeNaN();
    expect(n.field_provenance.tone.source).toBe('admin');
    const rm = h.prisma.__tables.recommendationPublishedGraph.find((g: any) => g.key === 'graph');
    expect(rm.body.nodes.find((x: any) => x.id === 'book-c')).toMatchObject({ public_note: 'Edited by hand', hop: 3, tone: 'wry' });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'recommendations.node_edited', resource_id: n.id, user_id: 'admin-1',
      metadata: expect.objectContaining({ graph_revision: r0 + 1, fields: expect.arrayContaining([expect.objectContaining({ field: 'hop', to: 3 })]) }),
    }));
    expect((await h.admin.verify()).ok).toBe(true); // verify stays consistent: read model == tables
  });

  it('optimistic concurrency: a second editor with the old version gets 409 edit_conflict and nothing is overwritten', async () => {
    const h = await liveTables();
    const v = dbNode(h, 'book-c').edit_version;
    const r0 = rev(h);
    await edit(h, 'book-c', { public_note: 'first' }, v);
    const err: any = await rejectsWith(edit(h, 'book-c', { public_note: 'second' }, v));
    expect([err.getStatus(), codeOf(err)]).toEqual([409, 'edit_conflict']);
    expect(err.getResponse()).toMatchObject({ current_version: 1, expected_version: 0 });
    expect(dbNode(h, 'book-c').public_note).toBe('first');
    expect(rev(h)).toBe(r0 + 1);
    const missing: any = await rejectsWith(h.admin.editNodeFields(uidOf(h.prisma, 'book-c'), { fields: { hop: 1 } }, 'a'));
    expect(codeOf(missing)).toBe('expected_version_required');
  });

  it('a dataset apply also moves the token, so an editor holding an older version cannot overwrite it', async () => {
    const h = await liveTables();
    const v = dbNode(h, 'book-c').edit_version;
    const d: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: [...base().nodes.filter((n: any) => n.id !== 'book-c'), node('book-c', 'book', { public_note: 'from dataset' })], edges: base().edges }), 'u', { base_revision: rev(h) });
    await h.service.publish(d.id, 'u');
    expect(dbNode(h, 'book-c').edit_version).toBe(v + 1);
    expect(codeOf(await rejectsWith(edit(h, 'book-c', { public_note: 'late' }, v)))).toBe('edit_conflict');
  });

  it('validates with the dataset schema rules and refuses identity, slug, status and merge state', async () => {
    const h = await liveTables();
    const r0 = rev(h);
    const bad: [string, Record<string, unknown>][] = [
      ['html', { public_note: '<b>x</b>' }],
      ['http url', { url: 'http://insecure.example' }],
      ['long note', { public_note: 'x'.repeat(301) }],
      ['negative hop', { hop: -1 }],
      ['float hop', { hop: 1.5 }],
      ['bad status', { indie_status: 'maybe' }],
      ['name', { name: 'Renamed' }],
      ['slug', { slug: 'other' }],
      ['uid', { id: 'x' }],
      ['status', { status: 'archived' }],
      ['merged_into_id', { merged_into_id: 'x' }],
      ['kind', { kind: 'author' }],
    ];
    for (const [, fields] of bad) {
      const err: any = await rejectsWith(edit(h, 'book-c', fields));
      expect(err.getStatus()).toBe(400);
    }
    expect(rev(h)).toBe(r0);
    expect((await rejectsWith(h.admin.editNodeFields(uidOf(h.prisma, 'book-c'), { expected_version: 0, fields: {} }, 'a')) as any).getStatus()).toBe(400);
    // the accepted values still parse with the dataset's own rules
    expect(parseDataset({ schema_version: 1, generated_at: '2026-12-01T00:00:00Z', wave: 1, seeds: [], nodes: [node('x', 'book', { url: 'http://insecure.example' })], edges: [] }).ok).toBe(false);
  });

  it('null clears an optional field; an unchanged value is a no-op (no revision bump, no audit, no provenance)', async () => {
    const h = await liveTables();
    await edit(h, 'book-c', { public_note: 'n', tone: 'dry' });
    const r = rev(h);
    const res: any = await edit(h, 'book-c', { public_note: null, tone: null });
    expect(res.changed.sort()).toEqual(['public_note', 'tone']);
    expect(dbNode(h, 'book-c')).toMatchObject({ public_note: null });
    expect(dbNode(h, 'book-c').metadata.tone).toBeUndefined();
    const same: any = await edit(h, 'book-c', { hop: dbNode(h, 'book-c').hop });
    expect(same).toMatchObject({ changed: [], graph_revision: null });
    expect(rev(h)).toBe(r + 1);
    expect(h.audit.log.mock.calls.filter((c: any[]) => c[0].event_type === 'recommendations.node_edited')).toHaveLength(2);
  });

  it('fails safely in legacy dataset mode, for merged or archived nodes, and for unknown nodes', async () => {
    const legacy = harness({ source: 'dataset' });
    await addPublished(legacy, base(), { wave: 1 });
    await legacy.admin.backfill(true, 'u');
    const e1: any = await rejectsWith(legacy.admin.editNodeFields(uidOf(legacy.prisma, 'book-c'), { expected_version: 0, fields: { hop: 2 } }, 'a'));
    expect([e1.getStatus(), codeOf(e1)]).toEqual([409, 'edit_requires_tables_mode']);
    expect(dbNode(legacy, 'book-c').hop).toBe(1);

    const h = await liveTables();
    dbNode(h, 'book-d').status = 'archived';
    expect(codeOf(await rejectsWith(edit(h, 'book-d', { hop: 2 })))).toBe('node_not_editable');
    expect(((await rejectsWith(h.admin.editNodeFields('missing', { expected_version: 0, fields: { hop: 2 } }, 'a'))) as any).getStatus()).toBe(404);
  });

  it('a dataset that disagrees with an admin-edited field is a blocking field_conflict; nothing is overwritten silently', async () => {
    const h = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin words', tone: 'wry' });
    const snap = ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-c' ? { ...n, public_note: 'old dataset words', tone: 'warm' } : n)), edges: base().edges });
    const d: any = await h.service.createDraft(snap, 'u', { base_revision: rev(h) });
    const item = d.apply_plan.blocking_items.find((b: any) => b.code === 'field_conflict');
    expect(item).toMatchObject({ slug: 'book-c', options: ['keep_admin', 'accept_incoming'] });
    expect(item.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'public_note', admin_value: 'admin words', incoming_value: 'old dataset words', edited_by: 'admin-1' }),
      expect.objectContaining({ field: 'tone', admin_value: 'wry', incoming_value: 'warm' }),
    ]));
    expect(d.apply_plan.summary.updated).toBe(0); // the admin values are kept in the preview
    expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('plan_blocked');
    expect(dbNode(h, 'book-c').public_note).toBe('admin words');
  });

  it('keep_admin keeps the value and the admin provenance; accept_incoming takes the dataset value and flips provenance to dataset', async () => {
    const h = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin words', tone: 'wry' });
    const snap = ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-c' ? { ...n, public_note: 'dataset words', tone: 'warm' } : n)), edges: base().edges });
    const d: any = await h.service.createDraft(snap, 'u', { base_revision: rev(h) });
    await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', { public_note: 'keep_admin', tone: 'accept_incoming' }) } }, 'u');
    const v = dbNode(h, 'book-c').edit_version;
    await h.service.publish(d.id, 'u');
    const n = dbNode(h, 'book-c');
    expect(n.public_note).toBe('admin words');
    expect(n.field_provenance.public_note.source).toBe('admin');
    expect(n.metadata.tone).toBe('warm');
    expect(n.field_provenance.tone).toMatchObject({ source: 'dataset', wave: 2 });
    expect(Date.parse(n.field_provenance.tone.at)).not.toBeNaN();
    expect(n.edit_version).toBe(v + 1);
  });

  it('a value equal to the admin value is not a conflict; fields with dataset provenance update freely; the first dataset write records provenance', async () => {
    const h = await liveTables();
    await edit(h, 'book-c', { public_note: 'same' });
    const eq = ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-c' ? { ...n, public_note: 'same' } : n.id === 'book-d' ? { ...n, public_note: 'new note' } : n)), edges: base().edges });
    const d: any = await h.service.createDraft(eq, 'u', { base_revision: rev(h) });
    expect(d.apply_plan.blocking_items).toEqual([]);
    await h.service.publish(d.id, 'u');
    expect(dbNode(h, 'book-d')).toMatchObject({ public_note: 'new note' });
    expect(dbNode(h, 'book-d').field_provenance.public_note).toMatchObject({ source: 'dataset', wave: 2 });
    expect(dbNode(h, 'book-c').field_provenance.public_note.source).toBe('admin');
  });

  it('in shadow mode (dataset-mode apply) the admin value is kept and the default is recorded, never failing the publish', async () => {
    const h = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin words' });
    const snap = ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes.map((n: any) => (n.id === 'book-c' ? { ...n, public_note: 'dataset words' } : n)), edges: base().edges });
    const plan = planApply({ dataset: snap, state: await loadState(h.prisma), mode: 'shadow' });
    expect(plan.defaulted).toEqual(expect.arrayContaining([{ code: 'field_conflict', slug: 'book-c', applied: 'keep_admin', count: 1 }]));
    expect(plan.blocking).toBe(false);
    expect(plan.updates.find((u) => u.id === uidOf(h.prisma, 'book-c'))).toBeUndefined();
  });

  it('resolve validates field_conflicts keys and choices; decisions carry to a superseding draft unconfirmed', async () => {
    const h = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin words' });
    const snap = (n: string) => ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes.map((x: any) => (x.id === 'book-c' ? { ...x, public_note: n } : x)), edges: base().edges });
    const d: any = await h.service.createDraft(snap('v1'), 'u', { base_revision: rev(h) });
    const hh = 'a'.repeat(64);
    for (const bad of [{ name: { choice: 'keep_admin', admin_hash: hh, incoming_hash: hh } }, { public_note: { choice: 'maybe', admin_hash: hh, incoming_hash: hh } }, { public_note: 'keep_admin' }, { public_note: { choice: 'keep_admin' } }]) {
      expect(((await rejectsWith(h.admin.resolve(d.id, { import_plan: { nodes: { 'book-c': { field_conflicts: bad } } } }, 'u'))) as any).getStatus()).toBe(400);
    }
    await h.admin.resolve(d.id, { import_plan: { nodes: decide(d.apply_plan, 'book-c', { public_note: 'accept_incoming' }) } }, 'u');
    const d2: any = await h.service.createDraft(snap('v2'), 'u', { supersedes_draft_id: d.id, base_revision: rev(h) });
    expect(row(h, d2.id).import_plan.nodes['book-c'].field_conflicts.public_note.choice).toBe('accept_incoming');
    expect(row(h, d2.id).import_plan.saved_at).toBeNull();
  });

  it('exposes provenance additively through the export (and the export still re-validates as a dataset)', async () => {
    const h = await liveTables();
    await edit(h, 'book-c', { public_note: 'admin words', hop: 4 });
    const exp: any = await h.admin.exportGraph();
    const c = exp.nodes.find((n: any) => n.id === 'book-c');
    expect(c.field_provenance.public_note).toMatchObject({ source: 'admin', by: 'admin-1' });
    expect(exp.nodes.find((n: any) => n.id === 'book-d').field_provenance).toBeUndefined();
    expect(exp.admin_edited_fields).toEqual([{ uid: uidOf(h.prisma, 'book-c'), slug: 'book-c', fields: expect.arrayContaining(['public_note', 'hop']) }]);
    const reparsed = parseDataset(exp);
    expect(reparsed.ok).toBe(true);
    expect((reparsed as any).data.nodes.find((n: any) => n.id === 'book-c').public_note).toBe('admin words'); // the exported value IS the admin value
    // a snapshot built from the export carries the admin values, so it does not conflict
    const d: any = await h.service.createDraft(exp, 'u', { base_revision: exp.graph_revision });
    expect(d.apply_plan.blocking_items.filter((b: any) => b.code === 'field_conflict')).toEqual([]);
  });

  it('every editable field works through the planner round trip (url, genre, publisher, cautions, indie_status)', async () => {
    const h = await liveTables();
    await edit(h, 'book-d', { url: 'https://x.example/d', genre: 'fantasy', publisher: 'Pub', cautions: 'violence', indie_status: 'small-press' });
    const snap = ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes, edges: base().edges });
    const d: any = await h.service.createDraft(snap, 'u', { base_revision: rev(h) });
    const fields = d.apply_plan.blocking_items.find((b: any) => b.code === 'field_conflict').fields.map((f: any) => f.field).sort();
    expect(fields).toEqual(['cautions', 'genre', 'indie_status', 'publisher', 'url']);
  });
});

describe('per-draft tombstone diff', () => {
  it('lists archived nodes that would be reactivated, active nodes that would be archived, and retired edges reactivated or retired', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, base(), { wave: 1 });
    await h.admin.backfill(true, 'u');
    // wave 2 drops book-d (its edge e3 retires)
    const w2 = ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' })] });
    const a: any = await h.service.createDraft(w2, 'u', { base_revision: rev(h) });
    expect(a.apply_plan.tombstones).toMatchObject({
      nodes_archived: [expect.objectContaining({ slug: 'book-d', uid: uidOf(h.prisma, 'book-d') })],
      edges_retired: [expect.objectContaining({ public_id: 'e3', from: 'rev-a', to: 'book-d', relation: 'recommends' })],
      nodes_reactivated: [], edges_reactivated: [], merged_resolved: [],
      totals: { nodes_archived: 1, edges_retired: 1, nodes_reactivated: 0, edges_reactivated: 0, merged_resolved: 0 },
    });
    await h.admin.resolve(a.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    await h.service.publish(a.id, 'u');
    expect(dbNode(h, 'book-d').status).toBe('archived');
    // the original content again: book-d comes back, and so does its retired edge
    const back: any = await h.service.createDraft(base(3), 'u', { base_revision: rev(h) });
    expect(back.apply_plan.tombstones).toMatchObject({
      nodes_reactivated: [expect.objectContaining({ slug: 'book-d' })],
      edges_reactivated: [expect.objectContaining({ public_id: 'e3' })],
      nodes_archived: [], edges_retired: [],
    });
    expect(back.apply_plan.summary.reactivated).toBe(1);
  });

  it('reports incoming nodes that resolve to a merged tombstone, by alias and by a stale uid', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, ds({ wave: 1, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c'), node('book-dup', 'book', { name: 'Book Dup', author: 'Other Author' })], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'rev-a', 'book-dup')] }), { wave: 1 });
    await h.admin.backfill(true, 'u');
    const loserUid = uidOf(h.prisma, 'book-dup');
    await h.admin.merge(uidOf(h.prisma, 'book-c'), { loser_id: loserUid, acknowledge: true }, 'u');
    const byAlias: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c'), node('book-dup', 'book', { name: 'Book Dup', author: 'Other Author' })], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'rev-a', 'book-dup')] }), 'u', { base_revision: rev(h) });
    expect(byAlias.apply_plan.tombstones.merged_resolved).toEqual([expect.objectContaining({ slug: 'book-dup', via: 'alias', survivor: expect.objectContaining({ slug: 'book-c' }) })]);
    const byUid: any = await h.service.createDraft(ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('book-c'), node('renamed-dup', 'book', { name: 'Book C', author: 'Some Author', uid: loserUid })], edges: [edge('e1', 'rev-a', 'book-c')] }), 'u', { base_revision: rev(h) });
    expect(byUid.apply_plan.tombstones.merged_resolved).toEqual([expect.objectContaining({ slug: 'renamed-dup', via: 'uid', loser: expect.objectContaining({ uid: loserUid }), survivor: expect.objectContaining({ slug: 'book-c' }) })]);
  });

  it('caps each list but reports the real totals', async () => {
    const h = harness({ source: 'tables' });
    const many = ds({ nodes: [node('rev-a', 'reviewer'), ...Array.from({ length: 130 }, (_, i) => node(`b-${i}`))], edges: [] });
    await addPublished(h, many);
    await h.admin.backfill(true, 'u');
    const d: any = await h.service.createDraft(ds({ wave: 2, nodes: [node('rev-a', 'reviewer')], edges: [] }), 'u', { base_revision: rev(h) });
    expect(d.apply_plan.tombstones.nodes_archived).toHaveLength(100);
    expect(d.apply_plan.tombstones.totals.nodes_archived).toBe(130);
  });

  it('is read-only: planning leaves every table untouched', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, base(), { wave: 1 });
    await h.admin.backfill(true, 'u');
    const d: any = await h.service.createDraft(plus('book-e'), 'u', { base_revision: rev(h) });
    const before = h.prisma.__snapshot();
    delete before.auditLog;
    await h.admin.plan(d.id);
    await h.service.listDatasets();
    const after = h.prisma.__snapshot();
    delete after.auditLog;
    expect(after).toEqual(before);
  });
});

describe('stale-aware mass-archive thresholds', () => {
  const many = (n: number) => ds({ nodes: [node('rev-a', 'reviewer'), ...Array.from({ length: n }, (_, i) => node(`b-${i}`))], edges: [] });
  const keep = (n: number) => ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), ...Array.from({ length: n }, (_, i) => node(`b-${i}`))], edges: [] });

  it('archiveThreshold: max(20, 10%) when current; max(5, 5%) when stale or unknown; never above the standard one', () => {
    expect(archiveThreshold(100, 'current')).toMatchObject({ threshold: 20, applied: 'standard', standard: 20, stale: 5 });
    expect(archiveThreshold(100)).toMatchObject({ threshold: 20, applied: 'standard' });
    for (const b of ['stale_soft', 'stale_hard', 'unknown'] as const) expect(archiveThreshold(100, b)).toMatchObject({ threshold: 5, applied: 'stale' });
    expect(archiveThreshold(1000, 'current').threshold).toBe(100);
    expect(archiveThreshold(1000, 'stale_soft').threshold).toBe(50);
    expect(archiveThreshold(10, 'unknown').threshold).toBeLessThanOrEqual(archiveThreshold(10, 'current').threshold);
    for (const n of [0, 1, 7, 40, 99, 100, 400, 5000]) {
      for (const b of ['stale_soft', 'stale_hard', 'unknown'] as const) expect(archiveThreshold(n, b).threshold).toBeLessThanOrEqual(archiveThreshold(n, 'current').threshold);
    }
  });

  it('a stale or unknown base marks a smaller archive as large; a current base does not (the same archive)', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, many(40));
    await h.admin.backfill(true, 'u');
    const r = rev(h);
    const cur: any = await h.service.createDraft(keep(30), 'u', { base_revision: r }); // 10 archived
    expect(cur.apply_plan.blocking_items[0]).toMatchObject({ code: 'mass_archive', archive_count: 10, threshold: 20, threshold_applied: 'standard', large: false });
    expect(cur.apply_plan.archive_guard).toMatchObject({ threshold: 20, applied: 'standard', would_archive: 10, large: false, base_status: 'current' });
    const unknown: any = await h.service.createDraft(keep(31), 'u'); // 9 archived, no base
    expect(unknown.apply_plan.blocking_items[0]).toMatchObject({ archive_count: 9, threshold: 5, threshold_applied: 'stale', large: true, base_status: 'unknown', standard_threshold: 20, stale_threshold: 5 });
    await h.admin.addIdentifier(uidOf(h.prisma, 'b-0'), { kind: 'isbn13', value: '9780306406157' }, 'u'); // merges/identifier edits: soft stale
    const soft: any = await h.service.createDraft(keep(32), 'u', { base_revision: r });
    expect(soft.apply_plan.blocking_items[0]).toMatchObject({ archive_count: 8, threshold: 5, large: true, base_status: 'stale_soft' });
    expect(soft.apply_plan.archive_guard).toMatchObject({ threshold: 5, applied: 'stale' });
  });

  it('a large archive needs an acknowledgement carrying its exact count; a bare boolean or a smaller count is not enough', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, many(40));
    await h.admin.backfill(true, 'u');
    const d: any = await h.service.createDraft(keep(31)); // unknown base: 9 archived is large
    const stale = await h.admin.resolve(d.id, { import_plan: { ack: { mass_archive: true } } }, 'u');
    expect(stale.apply_plan.blocking_items[0]).toMatchObject({ code: 'mass_archive', reason: 'count_mismatch', large: true });
    const wrong = await h.admin.resolve(d.id, { import_plan: { ack: { mass_archive: true, archive_count: 1 } } }, 'u');
    expect(wrong.apply_plan.blocking).toBe(true);
    expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('plan_blocked');
    const ok = await h.admin.resolve(d.id, { import_plan: { ack: { mass_archive: true, archive_count: 9 } } }, 'u');
    expect(ok.apply_plan.blocking).toBe(false);
    await h.service.publish(d.id, 'u');
    expect(h.prisma.__tables.recommendationNode.filter((n: any) => n.status === 'archived')).toHaveLength(9);
  });

  it('Decision 2 holds at every threshold: even one archived node needs an acknowledgement, on a current base and a stale one', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, many(40));
    await h.admin.backfill(true, 'u');
    const cur: any = await h.service.createDraft(keep(39), 'u', { base_revision: rev(h) });
    expect(cur.apply_plan.blocking_items[0]).toMatchObject({ code: 'mass_archive', archive_count: 1, large: false });
    const unk: any = await h.service.createDraft(keep(39).nodes.length ? ds({ wave: 3, nodes: keep(39).nodes as any, edges: [] }) : keep(39), 'u');
    expect(unk.apply_plan.blocking.valueOf()).toBe(true);
    expect(codeOf(await rejectsWith(h.service.publish(cur.id, 'u')))).toBe('plan_blocked');
  });

  it('the publish itself applies the same stale-aware threshold (a draft with an unknown base cannot sneak a large archive through with a bare ack)', async () => {
    const h = harness({ source: 'tables' });
    await addPublished(h, many(40));
    await h.admin.backfill(true, 'u');
    const d: any = await h.service.createDraft(keep(31)); // unknown base
    // an ack saved by a client that predates the count (stored directly): publish must still refuse
    await h.prisma.recommendationDataset.update({ where: { id: d.id }, data: { import_plan: { version: 1, nodes: {}, ack: { merges: [], mass_archive: true, reclaim_merged_alias: [], stale_base: false }, saved_at: new Date().toISOString(), saved_by: 'u' } } });
    expect(codeOf(await rejectsWith(h.service.publish(d.id, 'u')))).toBe('plan_blocked');
    expect(h.prisma.__tables.recommendationNode.filter((n: any) => n.status === 'archived')).toHaveLength(0);
  });

  it('shadow mode never archives a large share without the counted ack (stricter, never failing the publish)', async () => {
    const h = harness({ source: 'dataset' });
    await addPublished(h, many(40));
    await h.admin.backfill(true, 'u');
    const d: any = await h.service.createDraft(keep(31)); // unknown base: 9 archived is large
    await h.prisma.recommendationDataset.update({ where: { id: d.id }, data: { import_plan: { version: 1, nodes: {}, ack: { merges: [], mass_archive: true, reclaim_merged_alias: [], stale_base: false }, saved_at: new Date().toISOString(), saved_by: 'u' } } });
    const res: any = await h.service.publish(d.id, 'u');
    expect(res.status).toBe('published');
    expect(h.prisma.__tables.recommendationNode.filter((n: any) => n.status === 'archived')).toHaveLength(0);
    const rep = row(h, d.id).import_report;
    expect(rep.defaulted_decisions).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'archive_not_acknowledged', count: 9 })]));
  });
});

describe('the Backstage MCP surface stays draft-only', () => {
  it('registers no restore, edit or publish tool', async () => {
    const src = fs.readFileSync(require.resolve('../agent/backstage-tools'), 'utf8');
    expect(buildBackstageServer).toBeDefined();
    expect(src).not.toMatch(/restoreDataset|editNodeFields|\.publish\(|'restore_recommendation|'edit_recommendation_node/);
  });
});
