import { createFakePrisma } from '../__testing__/fake-prisma';
import { applyTo, archiveOk, assembled, ds, edge, node, nodesBySlug, plan, uidOf } from '../__testing__/builders';
import { PlanBlockedError } from './apply-dataset';
import { changeCount, planApply } from './plan-apply';
import { loadState } from './db-state';
import { toPublicPayload, withoutUid } from './public-payload';
import { validDataset } from '../fixtures';
import { parseDataset } from '../dataset.schema';

const base = () =>
  ds({
    wave: 1,
    seeds: ['rev-a'],
    nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c'), node('book-d')],
    edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
  });

describe('round trip: parse -> apply -> assemble -> toPublicPayload equals the input minus uid', () => {
  const fixtures: [string, () => any][] = [
    ['the shared valid fixture', () => parseDataset(validDataset()).ok && (parseDataset(validDataset()) as any).data],
    [
      'optional fields, seed order different from node order, several shortlist groups',
      () =>
        ds({
          wave: 3,
          seeds: ['rev-z', 'rev-a'],
          nodes: [
            node('rev-a', 'reviewer', { url: 'https://a.example/', tone: 'warm', cautions: 'none', first_seen: '2026-01-01', public_note: 'n' }),
            node('rev-z', 'reviewer'),
            node('book-c', 'book', { publisher: 'P', genre: 'G', identifiers: [{ kind: 'isbn', value: '9780756404741' }], aliases: ['Book C Alt'], previous_ids: ['old-c'], merges: ['gone'] }),
          ],
          edges: [edge('e1', 'rev-a', 'book-c', { platform: 'Substack', archive_url: 'https://web.archive.org/x', source_status: 'archived', public_note: 'good' })],
          shortlist: [
            { reader_type: 'Grimdark', blurb: 'dark', items: [{ node_id: 'book-c', why: 'w', quote: 'q', source_url: 'https://q.example/' }] },
            { reader_type: 'Cozy', items: [{ node_id: 'book-c', why: 'x' }] },
          ],
        }),
    ],
  ];
  it.each(fixtures)('%s', async (_n, make) => {
    const prisma = createFakePrisma();
    const data = make();
    await applyTo(prisma, data);
    const out: any = await assembled(prisma, data);
    expect(out.nodes.every((n: any) => typeof n.uid === 'string')).toBe(true);
    expect(withoutUid(toPublicPayload(out, 'tables'))).toEqual(withoutUid(toPublicPayload(data, 'dataset')));
  });
});

describe('idempotency', () => {
  it('a second apply of the same dataset writes nothing', async () => {
    const prisma = createFakePrisma();
    const first = await applyTo(prisma, base());
    expect(first.summary.created).toBe(4);
    expect(first.summary.edges_added).toBe(3);
    const before = prisma.__snapshot();
    const second = await applyTo(prisma, base());
    expect(changeCount(second.summary)).toBe(0);
    expect(prisma.__snapshot()).toEqual(before);
    expect(planApply({ dataset: base(), state: await loadState(prisma), mode: 'strict' }).blocking).toBe(false);
  });
});

describe('renames and aliases', () => {
  it('previous_ids keeps the uid, moves the old slug to aliases and leaves edges alone', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, base());
    const uid = uidOf(prisma, 'book-c');
    const next = ds({
      wave: 2, seeds: ['rev-a'],
      nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c2', 'book', { name: 'Book C', previous_ids: ['book-c'] }), node('book-d')],
      edges: [edge('e1', 'rev-a', 'book-c2'), edge('e2', 'auth-b', 'book-c2', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
    });
    const res = await applyTo(prisma, next);
    expect(res.summary.renamed).toBe(1);
    expect(uidOf(prisma, 'book-c2')).toBe(uid);
    expect(prisma.__tables.recommendationNodeSlugAlias.map((a: any) => [a.slug, a.node_id])).toEqual([['book-c', uid]]);
    expect(res.summary.edges_added + res.summary.edges_retired).toBe(0);
  });

  it('a strong identifier detects a rename when the old slug is gone', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), node('old-book', 'book', { identifiers: [{ kind: 'isbn', value: '0756404746' }] })], edges: [edge('e1', 'rev-a', 'old-book')] }));
    const uid = uidOf(prisma, 'old-book');
    const res = await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('new-book', 'book', { name: 'Renamed Title', identifiers: [{ kind: 'isbn', value: '978-0-7564-0474-1' }] })], edges: [edge('e1', 'rev-a', 'new-book')] }));
    expect(uidOf(prisma, 'new-book')).toBe(uid);
    expect(res.summary.created).toBe(0);
    expect(res.summary.renamed).toBe(1);
  });

  it('re-publishing the previous dataset reverses a rename (alias swaps back)', async () => {
    const prisma = createFakePrisma();
    const w1 = base();
    await applyTo(prisma, w1);
    const uid = uidOf(prisma, 'book-c');
    const w2 = ds({
      wave: 2, seeds: ['rev-a'],
      nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c2', 'book', { name: 'Book C', previous_ids: ['book-c'] }), node('book-d')],
      edges: [edge('e1', 'rev-a', 'book-c2'), edge('e2', 'auth-b', 'book-c2', { relation: 'co-publishes', edge_type: 'authorship' }), edge('e3', 'rev-a', 'book-d')],
    });
    await applyTo(prisma, w2);
    await applyTo(prisma, w1);
    expect(uidOf(prisma, 'book-c')).toBe(uid);
    expect(nodesBySlug(prisma).has('book-c2')).toBe(false);
    expect(prisma.__tables.recommendationNodeSlugAlias.map((a: any) => a.slug)).toEqual(['book-c2']);
    const out: any = await assembled(prisma, w1);
    expect(withoutUid(out)).toEqual(withoutUid(toPublicPayload(w1, 'dataset')));
  });

  it('a stale dataset still carrying a merged loser slug resolves to the survivor and does not rename it back', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), node('keep'), node('dup')], edges: [edge('e1', 'rev-a', 'keep'), edge('e2', 'rev-a', 'dup')] }));
    const keep = uidOf(prisma, 'keep');
    await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('keep', 'book', { merges: ['dup'] })], edges: [edge('e1', 'rev-a', 'keep')] }), { importPlan: plan({ ack: { merges: ['dup'], mass_archive: false, reclaim_merged_alias: [], stale_base: false } }) });
    await applyTo(prisma, ds({ wave: 3, nodes: [node('rev-a', 'reviewer'), node('dup')], edges: [edge('e1', 'rev-a', 'dup')] }));
    expect(uidOf(prisma, 'keep')).toBe(keep);
    expect(nodesBySlug(prisma).has('dup')).toBe(false);
  });
});

describe('archive and reactivate', () => {
  it('archives absent nodes (and retires their edges), then reactivates with the same uid and edges', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, base());
    const uid = uidOf(prisma, 'book-d');
    const w2 = ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' })] });
    // Even ONE archived node is never silent: strict mode blocks until the operator acknowledges it.
    await expect(applyTo(prisma, w2)).rejects.toMatchObject({
      plan: { blocking_items: [expect.objectContaining({ code: 'mass_archive', archive_count: 1, large: false, sample: ['book-d'] })] },
    });
    expect(nodesBySlug(prisma).get('book-d').status).toBe('active');
    const r2 = await applyTo(prisma, w2, { importPlan: archiveOk() });
    expect(r2.summary.archived).toBe(1);
    expect(r2.summary.edges_retired).toBe(1);
    const d = nodesBySlug(prisma).get('book-d');
    expect(d).toMatchObject({ id: uid, status: 'archived', archived_in_wave: 2 });
    expect((await assembled(prisma, w2)).nodes.map((n: any) => n.id)).not.toContain('book-d');
    const r3 = await applyTo(prisma, base());
    expect(r3.summary.reactivated).toBe(1);
    expect(r3.summary.edges_added).toBe(0);
    expect(nodesBySlug(prisma).get('book-d')).toMatchObject({ id: uid, status: 'active', archived_in_wave: null });
    expect(prisma.__tables.recommendationEdge.filter((e: any) => e.status === 'active')).toHaveLength(3);
  });

  it('blocks a mass archive above max(20, 10%) until it is acknowledged', async () => {
    const prisma = createFakePrisma();
    const many = Array.from({ length: 30 }, (_, i) => node(`b-${i}`));
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), ...many], edges: [] }));
    const small = ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('b-0')], edges: [] });
    await expect(applyTo(prisma, small)).rejects.toBeInstanceOf(PlanBlockedError);
    await expect(applyTo(prisma, small)).rejects.toMatchObject({ plan: { blocking_items: [expect.objectContaining({ code: 'mass_archive', archive_count: 29, large: true })] } });
    // Changed in Phase B: a LARGE archive (above the applicable threshold) must be acknowledged with its exact count, so a bare
    // boolean no longer unblocks it (and a confirmation for a smaller archive cannot be reused for a bigger one).
    await expect(applyTo(prisma, small, { importPlan: plan({ ack: { merges: [], mass_archive: true, reclaim_merged_alias: [], stale_base: false } }) })).rejects.toMatchObject({
      plan: { blocking_items: [expect.objectContaining({ code: 'mass_archive', reason: 'count_mismatch' })] },
    });
    await expect(applyTo(prisma, small, { importPlan: plan({ ack: { merges: [], mass_archive: true, archive_count: 3, reclaim_merged_alias: [], stale_base: false } }) })).rejects.toBeInstanceOf(PlanBlockedError);
    const res = await applyTo(prisma, small, { importPlan: plan({ ack: { merges: [], mass_archive: true, archive_count: 29, reclaim_merged_alias: [], stale_base: false } }) });
    expect(res.summary.archived).toBe(29);
  });
});

describe('shadow mode never archives silently', () => {
  const w2 = () => ds({ wave: 2, seeds: ['rev-a'], nodes: [node('rev-a', 'reviewer'), node('auth-b', 'author'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c'), edge('e2', 'auth-b', 'book-c', { relation: 'co-publishes', edge_type: 'authorship' })] });

  it('without ack.mass_archive it leaves the missing node active and records archive_not_acknowledged with the count', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, base());
    const res = await applyTo(prisma, w2(), { mode: 'shadow' });
    expect(res.summary.archived).toBe(0);
    expect(nodesBySlug(prisma).get('book-d').status).toBe('active');
    expect(res.plan.defaulted).toContainEqual({ code: 'archive_not_acknowledged', slug: '*', applied: 'not_performed', count: 1 });
  });

  it('with ack.mass_archive it archives as planned and records nothing for a small archive', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, base());
    const res = await applyTo(prisma, w2(), { mode: 'shadow', importPlan: archiveOk() });
    expect(res.summary.archived).toBe(1);
    expect(nodesBySlug(prisma).get('book-d').status).toBe('archived');
    expect(res.plan.defaulted.map((d: any) => d.code)).not.toContain('archive_not_acknowledged');
  });

  it('a large unacknowledged archive is skipped too', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), ...Array.from({ length: 30 }, (_, i) => node(`b-${i}`))], edges: [] }));
    const res = await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('b-0')], edges: [] }), { mode: 'shadow' });
    expect(res.summary.archived).toBe(0);
    expect(res.plan.defaulted).toContainEqual(expect.objectContaining({ code: 'archive_not_acknowledged', count: 29 }));
    expect([...nodesBySlug(prisma).values()].filter((n: any) => n.status === 'archived')).toHaveLength(0);
  });
});

describe('merge', () => {
  const setup = async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({
      nodes: [node('rev-a', 'reviewer'), node('rev-b', 'reviewer'), node('keep'), node('dup', 'book', { identifiers: [{ kind: 'asin', value: 'B00ABC1234' }] })],
      edges: [edge('e1', 'rev-a', 'keep', { source_url: 'https://s.example/same' }), edge('e2', 'rev-a', 'dup', { source_url: 'https://s.example/same' }), edge('e3', 'rev-b', 'dup'), edge('e4', 'dup', 'keep', { relation: 'blurbed', edge_type: 'blurb' })],
      shortlist: [{ reader_type: 'R', items: [{ node_id: 'dup', why: 'w' }] }],
    }));
    return prisma;
  };
  const merged = (extra: Record<string, unknown> = {}) =>
    ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('rev-b', 'reviewer'), node('keep', 'book', { merges: ['dup'], ...extra })], edges: [edge('e1', 'rev-a', 'keep', { source_url: 'https://s.example/same' }), edge('e3', 'rev-b', 'keep')], shortlist: [{ reader_type: 'R', items: [{ node_id: 'keep', why: 'w' }] }] });

  it('every merge is a blocking merge_requires_ack in strict mode and writes nothing', async () => {
    const prisma = await setup();
    const before = prisma.__snapshot();
    await expect(applyTo(prisma, merged())).rejects.toMatchObject({ plan: { blocking_items: expect.arrayContaining([expect.objectContaining({ code: 'merge_requires_ack', slug: 'dup' })]) } });
    expect(prisma.__snapshot()).toEqual(before);
  });

  it('with an acknowledgement: loser merged, slug aliased, edges repointed, duplicates and self-loops retired, identifiers moved', async () => {
    const prisma = await setup();
    const keep = uidOf(prisma, 'keep');
    const dup = uidOf(prisma, 'dup');
    const res = await applyTo(prisma, merged(), { importPlan: plan({ ack: { merges: ['dup'], mass_archive: false, reclaim_merged_alias: [], stale_base: false } }) });
    expect(res.summary.merged).toBe(1);
    const loser = prisma.__tables.recommendationNode.find((n: any) => n.id === dup);
    expect(loser).toMatchObject({ status: 'merged', merged_into_id: keep });
    expect(loser.slug).toMatch(/^dup~merged-/);
    expect(prisma.__tables.recommendationNodeSlugAlias).toEqual([expect.objectContaining({ slug: 'dup', node_id: keep })]);
    expect(prisma.__tables.recommendationIdentifier.find((i: any) => i.kind === 'asin').node_id).toBe(keep);
    const active = prisma.__tables.recommendationEdge.filter((e: any) => e.status === 'active');
    expect(active.map((e: any) => e.public_id).sort()).toEqual(['e1', 'e3']);
    expect(active.every((e: any) => e.source_node_id !== dup && e.target_node_id !== dup)).toBe(true);
    expect(prisma.__tables.recommendationShortlistItem[0].node_id).toBe(keep);
  });

  it('a second apply of the merged dataset needs no acknowledgement and changes nothing', async () => {
    const prisma = await setup();
    await applyTo(prisma, merged(), { importPlan: plan({ ack: { merges: ['dup'], mass_archive: false, reclaim_merged_alias: [], stale_base: false } }) });
    const before = prisma.__snapshot();
    const res = await applyTo(prisma, merged());
    expect(changeCount(res.summary)).toBe(0);
    expect(prisma.__snapshot()).toEqual(before);
  });

  it('flattens children: merge A into B, then B into C leaves A pointing at C (depth 1)', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), node('a'), node('b'), node('c')], edges: [edge('e1', 'rev-a', 'a'), edge('e2', 'rev-a', 'b'), edge('e3', 'rev-a', 'c')] }));
    const ack = (k: string[]) => plan({ ack: { merges: k, mass_archive: false, reclaim_merged_alias: [], stale_base: false } });
    await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('b', 'book', { merges: ['a'] }), node('c')], edges: [edge('e2', 'rev-a', 'b'), edge('e3', 'rev-a', 'c')] }), { importPlan: ack(['a']) });
    const a = uidOf(prisma, 'a~merged-' + prisma.__tables.recommendationNode.find((n: any) => n.slug.startsWith('a~merged')).id.slice(0, 8));
    await applyTo(prisma, ds({ wave: 3, nodes: [node('rev-a', 'reviewer'), node('c', 'book', { merges: ['b'] })], edges: [edge('e3', 'rev-a', 'c')] }), { importPlan: ack(['b']) });
    const c = uidOf(prisma, 'c');
    expect(prisma.__tables.recommendationNode.find((n: any) => n.id === a).merged_into_id).toBe(c);
    expect(prisma.__tables.recommendationNodeSlugAlias.every((al: any) => al.node_id === c)).toBe(true);
  });

  it('shadow mode does not perform an unacknowledged merge', async () => {
    const prisma = await setup();
    const res = await applyTo(prisma, merged(), { mode: 'shadow' });
    expect(res.summary.merged).toBe(0);
    expect(res.plan.defaulted).toEqual([
      { code: 'merge_requires_ack', slug: 'dup', applied: 'not_performed' },
      // the unmerged loser is absent from the dataset, so it is also an unacknowledged archive
      { code: 'archive_not_acknowledged', slug: '*', applied: 'not_performed', count: 1 },
    ]);
  });
});

describe('kind changes', () => {
  it('author <-> reviewer is changed in place with a warning', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('p', 'author')] }));
    const res = await applyTo(prisma, ds({ wave: 2, nodes: [node('p', 'reviewer')] }));
    expect(res.plan.warnings.map((w: any) => w.code)).toContain('kind_change');
    expect(nodesBySlug(prisma).get('p')).toMatchObject({ kind: 'reviewer' });
  });

  it('book <-> person is allowed in place with no readers, and blocks when a hook reports readers', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('x', 'book')] }));
    const uid = uidOf(prisma, 'x');
    const hooks = [{ countReaders: async () => new Map([[uid, 3]]), repointOnMerge: async () => undefined }];
    await expect(applyTo(prisma, ds({ wave: 2, nodes: [node('x', 'author')] }), { hooks })).rejects.toMatchObject({
      plan: { blocking_items: [expect.objectContaining({ code: 'kind_change_with_readers', readers: 3 })] },
    });
    const res = await applyTo(prisma, ds({ wave: 2, nodes: [node('x', 'author')] }));
    expect(res.plan.warnings.map((w: any) => w.code)).toContain('kind_change');
  });
});

describe('identifier conflicts', () => {
  const setup = async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('a', 'book', { identifiers: [{ kind: 'isbn', value: '9780756404741' }] }), node('b', 'book', { name: 'Other Book' })] }));
    return prisma;
  };
  const next = () => ds({ wave: 2, nodes: [node('a', 'book', { identifiers: [{ kind: 'isbn', value: '9780756404741' }] }), node('b', 'book', { name: 'Other Book', identifiers: [{ kind: 'isbn', value: '9780756404741' }] })] });

  it('blocks when a strong identifier belongs to another active node; skip_identifiers resolves it', async () => {
    const prisma = await setup();
    await expect(applyTo(prisma, next())).rejects.toMatchObject({ plan: { blocking_items: [expect.objectContaining({ code: 'identifier_conflict', slug: 'b' })] } });
    const res = await applyTo(prisma, next(), { importPlan: plan({ nodes: { b: { skip_identifiers: ['isbn:9780756404741'] } } }) });
    expect(res.summary.identifiers_added).toBe(0);
  });

  it('shadow mode skips the conflicting identifier and records it', async () => {
    const prisma = await setup();
    const res = await applyTo(prisma, next(), { mode: 'shadow' });
    expect(res.plan.defaulted).toEqual([{ code: 'identifier_conflict', slug: 'b', applied: 'identifier_skipped' }]);
    expect(prisma.__tables.recommendationIdentifier).toHaveLength(1);
  });

  it('a strong identifier on a node whose slug is still present is blocking duplicate_work', async () => {
    const prisma = await setup();
    const dup = ds({ wave: 2, nodes: [node('a', 'book', { identifiers: [{ kind: 'isbn', value: '9780756404741' }] }), node('b', 'book', { name: 'Other Book' }), node('c', 'book', { name: 'Third', identifiers: [{ kind: 'isbn', value: '9780756404741' }] })] });
    await expect(applyTo(prisma, dup)).rejects.toMatchObject({ plan: { blocking_items: [expect.objectContaining({ code: 'duplicate_work', slug: 'c' })] } });
  });
});

describe('slug collisions (archived holder, three exits)', () => {
  const setup = async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), node('ember-gate', 'book', { name: 'Ember Gate', author: 'Ann Old' })], edges: [edge('e1', 'rev-a', 'ember-gate')] }));
    await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer')], edges: [] }), { importPlan: archiveOk() });
    return prisma;
  };
  const incoming = () => ds({ wave: 3, nodes: [node('rev-a', 'reviewer'), node('ember-gate', 'book', { name: 'The Ember Gate (2024)', author: 'Bea New' })], edges: [edge('e9', 'rev-a', 'ember-gate')] });

  it('blocks with all three options and both works shown', async () => {
    const prisma = await setup();
    await expect(applyTo(prisma, incoming())).rejects.toMatchObject({
      plan: { blocking_items: [expect.objectContaining({ code: 'slug_collision', slug: 'ember-gate', holder: expect.objectContaining({ status: 'archived', name: 'Ember Gate' }), options: ['reactivate', 'new_work_reclaim_slug', 'new_work_rename'] })] },
    });
  });

  it('reactivate: it is the same work after all', async () => {
    const prisma = await setup();
    const old = uidOf(prisma, 'ember-gate');
    await applyTo(prisma, incoming(), { importPlan: plan({ nodes: { 'ember-gate': { slug_collision: 'reactivate' } } }) });
    expect(nodesBySlug(prisma).get('ember-gate')).toMatchObject({ id: old, status: 'active', name: 'The Ember Gate (2024)' });
  });

  it('new_work_reclaim_slug: the archived holder gets <slug>~a<wave>, the new work takes the clean slug', async () => {
    const prisma = await setup();
    const old = uidOf(prisma, 'ember-gate');
    await applyTo(prisma, incoming(), { importPlan: plan({ nodes: { 'ember-gate': { slug_collision: 'new_work_reclaim_slug' } } }) });
    const by = nodesBySlug(prisma);
    expect(by.get('ember-gate~a3')).toMatchObject({ id: old, status: 'archived' });
    expect(by.get('ember-gate')).toMatchObject({ status: 'active', author_name: 'Bea New' });
    expect(by.get('ember-gate').id).not.toBe(old);
  });

  it('new_work_rename: the new work takes rename_to and the incoming slug still maps its edges', async () => {
    const prisma = await setup();
    const old = uidOf(prisma, 'ember-gate');
    await applyTo(prisma, incoming(), { importPlan: plan({ nodes: { 'ember-gate': { slug_collision: 'new_work_rename', rename_to: 'ember-gate-2024' } } }) });
    const by = nodesBySlug(prisma);
    expect(by.get('ember-gate')).toMatchObject({ id: old, status: 'archived' });
    expect(by.get('ember-gate-2024')).toMatchObject({ status: 'active' });
    const edgeRow = prisma.__tables.recommendationEdge.find((e: any) => e.public_id === 'e9');
    expect(edgeRow.target_node_id).toBe(by.get('ember-gate-2024').id);
  });

  it('an alias holder collides the same way, and reclaiming an alias of a MERGED node needs its own acknowledgement', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), node('keep'), node('dup', 'book', { name: 'Dup Title' })], edges: [edge('e1', 'rev-a', 'keep'), edge('e2', 'rev-a', 'dup')] }));
    await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer'), node('keep', 'book', { merges: ['dup'] })], edges: [edge('e1', 'rev-a', 'keep')] }), { importPlan: plan({ ack: { merges: ['dup'], mass_archive: false, reclaim_merged_alias: [], stale_base: false } }) });
    const reuse = ds({ wave: 3, nodes: [node('rev-a', 'reviewer'), node('keep'), node('dup', 'book', { name: 'A Different Book', author: 'Zed Else' })], edges: [edge('e1', 'rev-a', 'keep'), edge('e5', 'rev-a', 'dup')] });
    const reclaim = { nodes: { dup: { slug_collision: 'new_work_reclaim_slug' as const } } };
    await expect(applyTo(prisma, reuse, { importPlan: plan(reclaim) })).rejects.toMatchObject({ plan: { blocking_items: [expect.objectContaining({ code: 'slug_collision', reason: 'needs_ack_reclaim_merged_alias' })] } });
    await applyTo(prisma, reuse, { importPlan: plan({ ...reclaim, ack: { merges: [], mass_archive: false, reclaim_merged_alias: ['dup'], stale_base: false } }) });
    expect(nodesBySlug(prisma).get('dup')).toMatchObject({ status: 'active', author_name: 'Zed Else' });
    expect(prisma.__tables.recommendationNodeSlugAlias.map((a: any) => a.slug)).not.toContain('dup');
  });
});

describe('uid handling', () => {
  it('a wrong uid (match key differs) is a blocking uid_mismatch; the operator can bind or ignore in shadow mode', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('x', 'book', { name: 'Alpha' }), node('y', 'book', { name: 'Beta' })] }));
    const wrong = uidOf(prisma, 'y');
    const bot = ds({ wave: 2, nodes: [node('x', 'book', { name: 'Alpha', uid: wrong }), node('y', 'book', { name: 'Beta' })] });
    await expect(applyTo(prisma, bot)).rejects.toMatchObject({ plan: { blocking_items: expect.arrayContaining([expect.objectContaining({ code: 'uid_mismatch', slug: 'x' })]) } });
    const res = await applyTo(prisma, bot, { mode: 'shadow' });
    expect(res.plan.defaulted).toEqual([{ code: 'uid_mismatch', slug: 'x', applied: 'ignored_uid' }]);
    expect(nodesBySlug(prisma).get('x').id).not.toBe(wrong);
  });

  it('a correct uid binds even when the slug changed, and an unknown uid is ignored with a warning', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('x', 'book', { name: 'Alpha' })] }));
    const uid = uidOf(prisma, 'x');
    await applyTo(prisma, ds({ wave: 2, nodes: [node('x-new', 'book', { name: 'Alpha', uid })] }));
    expect(uidOf(prisma, 'x-new')).toBe(uid);
    const res = await applyTo(prisma, ds({ wave: 3, nodes: [node('x-new', 'book', { name: 'Alpha', uid: '00000000-0000-4000-8000-000000000000' })] }));
    expect(res.plan.warnings.map((w: any) => w.code)).toContain('unknown_uid');
  });
});

describe('probable rename', () => {
  it('blocks when a new slug matches exactly one unclaimed node by title and author; both decisions work', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('old-slug', 'book', { name: 'The Long Road', author: 'Ann Writer' })] }));
    const uid = uidOf(prisma, 'old-slug');
    const next = () => ds({ wave: 2, nodes: [node('new-slug', 'book', { name: 'Long Road', author: 'Writer, Ann' })] });
    await expect(applyTo(prisma, next())).rejects.toMatchObject({ plan: { blocking_items: expect.arrayContaining([expect.objectContaining({ code: 'probable_rename', slug: 'new-slug' })]) } });
    await applyTo(prisma, next(), { importPlan: plan({ nodes: { 'new-slug': { action: 'bind', uid } } }) });
    expect(uidOf(prisma, 'new-slug')).toBe(uid);

    const prisma2 = createFakePrisma();
    await applyTo(prisma2, ds({ nodes: [node('old-slug', 'book', { name: 'The Long Road', author: 'Ann Writer' })] }));
    const res = await applyTo(prisma2, next(), { importPlan: archiveOk({ nodes: { 'new-slug': { action: 'new' } } }) });
    expect(res.summary.created).toBe(1);
    expect(nodesBySlug(prisma2).get('old-slug').status).toBe('archived');
  });
});

describe('edges', () => {
  it('renumbering every edge id between waves creates and retires nothing, and updates public_id', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, base());
    const renumbered = ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes, edges: base().edges.map((e, i) => ({ ...e, id: `n${i}` })) });
    const res = await applyTo(prisma, renumbered);
    expect(res.summary.edges_added).toBe(0);
    expect(res.summary.edges_retired).toBe(0);
    expect(res.summary.edges_updated).toBe(3);
    expect(prisma.__tables.recommendationEdge.map((e: any) => e.public_id).sort()).toEqual(['n0', 'n1', 'n2']);
  });

  it('a reused id with a changed target is a new tuple: the old edge is retired, a new one created', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, base());
    const next = ds({ wave: 2, seeds: ['rev-a'], nodes: base().nodes, edges: [edge('e1', 'rev-a', 'book-d'), base().edges[1], base().edges[2]] });
    const res = await applyTo(prisma, next);
    expect(res.summary.edges_added).toBe(1);
    expect(res.summary.edges_retired).toBe(1);
  });

  it('de-duplicates two incoming edges with the same evidence tuple (first wins) and reports the rest', async () => {
    const prisma = createFakePrisma();
    const dup = ds({ nodes: [node('rev-a', 'reviewer'), node('book-c')], edges: [edge('e1', 'rev-a', 'book-c', { source_url: 'https://s.example/p' }), edge('e2', 'rev-a', 'book-c', { source_url: 'https://s.example/p/?utm_source=x' })] });
    const res = await applyTo(prisma, dup);
    expect(res.summary.edges_added).toBe(1);
    expect(res.plan.edges.deduped).toEqual([{ id: 'e2', reason: 'duplicate_evidence', duplicate_of: 'e1' }]);
  });
});

describe('shadow-mode generated slugs', () => {
  const setup = async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), node('ember-gate', 'book', { name: 'Ember Gate', author: 'Ann Old' })] }));
    await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer')] }), { mode: 'shadow', importPlan: archiveOk() }); // acknowledged archive
    return prisma;
  };
  const wave3 = () => ds({ wave: 3, nodes: [node('rev-a', 'reviewer'), node('ember-gate', 'book', { name: 'Totally Different', author: 'Bea New' })] });

  it('generates <slug>-w<wave>, records the default, and a reapply reuses the node instead of minting another', async () => {
    const prisma = await setup();
    const r1 = await applyTo(prisma, wave3(), { mode: 'shadow' });
    expect(r1.plan.defaulted).toEqual([{ code: 'slug_collision', slug: 'ember-gate', applied: 'new_work_rename', generated_slug: 'ember-gate-w3' }]);
    const created = nodesBySlug(prisma).get('ember-gate-w3');
    expect(created).toBeTruthy();
    const r2 = await applyTo(prisma, wave3(), { mode: 'shadow' });
    expect(r2.summary.created).toBe(0);
    expect(prisma.__tables.recommendationNode.filter((n: any) => n.slug.startsWith('ember-gate-w3'))).toHaveLength(1);
    expect(changeCount(r2.summary)).toBe(0);
  });

  it('skips a candidate held by an unrelated node and uses the next suffix', async () => {
    const prisma = await setup();
    prisma.__tables.recommendationNode.push({ id: 'other', slug: 'ember-gate-w3', kind: 'book', name: 'Unrelated', author_name: 'X', match_key: 'book|unrelated|x', status: 'active', metadata: {}, merged_into_id: null, first_wave: 1, last_wave: 1 });
    const r = await applyTo(prisma, wave3(), { mode: 'shadow' });
    expect(r.plan.defaulted[0].generated_slug).toBe('ember-gate-w3-2');
  });

  it('reports slug_default_exhausted after 20 candidates without writing anything', async () => {
    const prisma = await setup();
    for (let i = 1; i <= 20; i++) {
      prisma.__tables.recommendationNode.push({ id: `o${i}`, slug: i === 1 ? 'ember-gate-w3' : `ember-gate-w3-${i}`, kind: 'book', name: `Unrelated ${i}`, author_name: 'X', match_key: `book|unrelated ${i}|x`, status: 'active', metadata: {}, merged_into_id: null, first_wave: 1, last_wave: 1 });
    }
    const before = prisma.__snapshot();
    await expect(applyTo(prisma, wave3(), { mode: 'shadow' })).rejects.toMatchObject({ code: 'slug_default_exhausted' });
    expect(prisma.__snapshot()).toEqual(before);
  });

  it('truncates the base so a generated slug stays within 120 characters', async () => {
    const prisma = createFakePrisma();
    const long = 'a'.repeat(120);
    await applyTo(prisma, ds({ nodes: [node('rev-a', 'reviewer'), node(long, 'book', { name: 'First', author: 'A One' })] }));
    await applyTo(prisma, ds({ wave: 2, nodes: [node('rev-a', 'reviewer')] }), { importPlan: archiveOk() });
    const r = await applyTo(prisma, ds({ wave: 3, nodes: [node('rev-a', 'reviewer'), node(long, 'book', { name: 'Second', author: 'B Two' })] }), { mode: 'shadow' });
    expect(r.plan.defaulted[0].generated_slug!.length).toBeLessThanOrEqual(120);
    expect(r.plan.defaulted[0].generated_slug!.endsWith('-w3')).toBe(true);
  });
});

describe('blocked strict apply', () => {
  it('writes nothing', async () => {
    const prisma = createFakePrisma();
    await applyTo(prisma, ds({ nodes: [node('x', 'book', { name: 'Alpha' }), node('y', 'book', { name: 'Beta' })] }));
    const before = prisma.__snapshot();
    const wrong = uidOf(prisma, 'y');
    await expect(applyTo(prisma, ds({ wave: 2, nodes: [node('x', 'book', { name: 'Alpha', uid: wrong }), node('z', 'book', { name: 'New' })] }))).rejects.toBeInstanceOf(PlanBlockedError);
    expect(prisma.__snapshot()).toEqual(before);
  });
});
