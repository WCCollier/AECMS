import { canonicalJson, toPublicPayload, withoutUid } from './public-payload';
import { assemblePayload, buildMatchIndex } from './assemble';
import { emptyState } from './types';

const UID = '11111111-1111-4111-8111-111111111111';
const payload = () => ({
  schema_version: 1,
  generated_at: '2026-12-01T00:00:00Z',
  wave: 2,
  seeds: ['a'],
  nodes: [
    { id: 'a', uid: UID, type: 'reviewer', name: 'A', indie_status: 'indie', hop: 0, identifiers: [{ kind: 'isbn', value: '1' }], aliases: ['x'], previous_ids: ['o'], merges: ['m'] },
    { id: 'b', type: 'book', name: 'B', indie_status: 'indie', hop: 1 },
  ],
  edges: [],
  shortlist: [],
});

describe('toPublicPayload', () => {
  it('removes identifiers, aliases, previous_ids, merges and uid in dataset mode', () => {
    const out: any = toPublicPayload(payload(), 'dataset');
    expect(Object.keys(out.nodes[0])).toEqual(['id', 'type', 'name', 'indie_status', 'hop']);
  });
  it('keeps uid but removes the four private fields in tables mode', () => {
    const out: any = toPublicPayload(payload(), 'tables');
    expect(Object.keys(out.nodes[0])).toEqual(['id', 'uid', 'type', 'name', 'indie_status', 'hop']);
  });
  it('never mutates its input', () => {
    const p = payload();
    const copy = JSON.stringify(p);
    toPublicPayload(p, 'dataset');
    toPublicPayload(p, 'tables');
    expect(JSON.stringify(p)).toBe(copy);
  });
  it('returns the very same object when there is nothing to strip (byte identity)', () => {
    const clean = { ...payload(), nodes: [payload().nodes[1]] };
    expect(toPublicPayload(clean, 'dataset')).toBe(clean);
    expect(toPublicPayload(clean, 'tables')).toBe(clean);
  });
  it('is tolerant of odd shapes', () => {
    expect(toPublicPayload(null as any, 'dataset')).toBeNull();
    expect(toPublicPayload({ nodes: 'x' } as any, 'dataset')).toEqual({ nodes: 'x' });
    expect(toPublicPayload({ nodes: [null, 1] } as any, 'dataset')).toEqual({ nodes: [null, 1] });
  });
  it('withoutUid only removes uid', () => {
    const out: any = withoutUid(payload());
    expect(out.nodes[0].uid).toBeUndefined();
    expect(out.nodes[0].identifiers).toBeDefined();
  });
});

describe('canonicalJson', () => {
  it('is independent of key order and skips undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: [{ y: 1, x: 2 }] }, u: undefined })).toBe(canonicalJson({ a: { c: [{ x: 2, y: 1 }], d: 1 }, b: 1 }));
  });
});

describe('assembler details', () => {
  const node = (over: any) => ({
    id: 'id', slug: 's', kind: 'book', name: 'N', author_name: null, publisher: null, genre: null, indie_status: 'indie', hop: 0, url: null,
    public_note: null, metadata: {}, match_key: 'k', is_seed: false, sort_order: 0, status: 'active', merged_into_id: null, first_wave: 1,
    last_wave: 1, archived_in_wave: null, archived_at: null, merged_at: null, ...over,
  });
  it('omits nulls, only active nodes, only edges between active nodes, and emits whitelisted metadata only', () => {
    const state = emptyState();
    state.nodes = [
      node({ id: '1', slug: 'a', kind: 'reviewer', metadata: { tone: 'warm', secret: 'x', seed_rank: 0 }, is_seed: true }),
      node({ id: '2', slug: 'b', sort_order: 1 }),
      node({ id: '3', slug: 'c', status: 'archived', sort_order: 2 }),
    ];
    const edge = (id: string, s: string, t: string, status = 'active') => ({
      id, evidence_key: id, public_id: id, source_node_id: s, target_node_id: t, relation: 'recommends', edge_type: 'explicit-recommendation', platform: null,
      source_url: 'https://x.example/', source_url_key: 'k', archive_url: null, source_status: null, date_found: 'd', public_note: null, metadata: {},
      sort_order: 0, status, first_wave: 1, last_wave: 1, retired_in_wave: null,
    });
    state.edges = [edge('e1', '1', '2'), edge('e2', '1', '3'), edge('e3', '1', '2', 'retired')];
    const out: any = assemblePayload(state, { schema_version: 1, generated_at: 'g', wave: 4 });
    expect(out.nodes.map((n: any) => n.id)).toEqual(['a', 'b']);
    expect(out.nodes[0]).toEqual({ id: 'a', uid: '1', type: 'reviewer', name: 'N', tone: 'warm', indie_status: 'indie', hop: 0 });
    expect(out.edges.map((e: any) => e.id)).toEqual(['e1']);
    expect(out.seeds).toEqual(['a']);
    expect(JSON.stringify(out)).not.toMatch(/secret|seed_rank/);
  });

  it('builds a compact match index of active books with sorted identifiers and a stable etag', () => {
    const state = emptyState();
    state.nodes = [node({ id: '2', slug: 'zed', name: 'The Zed Book', author_name: 'Smith, John' }), node({ id: '1', slug: 'abe', name: 'Abe', author_name: 'Q R', kind: 'book' }), node({ id: '9', slug: 'pp', kind: 'author' }), node({ id: '8', slug: 'old', status: 'archived' })];
    state.identifiers = [
      { id: 'i1', node_id: '2', kind: 'isbn', value_norm: '9780756404741', value_raw: null, source: 'dataset' },
      { id: 'i2', node_id: '2', kind: 'asin', value_norm: 'B00ABC1234', value_raw: null, source: 'dataset' },
      { id: 'i3', node_id: '2', kind: 'goodreads_book_id', value_norm: '123456', value_raw: null, source: 'dataset' },
      { id: 'i4', node_id: '2', kind: 'title_alias', value_norm: 'zed book alt', value_raw: null, source: 'dataset' },
    ];
    const mi = buildMatchIndex(state, 7);
    expect(mi.books.map((b) => b.slug)).toEqual(['abe', 'zed']);
    expect(mi.books[1]).toEqual({ uid: '2', slug: 'zed', tk: 'zed book', ak: 'smith j', isbn: ['9780756404741'], asin: ['B00ABC1234'], gr: ['123456'], alias: ['zed book alt'] });
    expect(mi.wave).toBe(7);
    expect(buildMatchIndex(state, 7).etag).toBe(mi.etag);
    expect(buildMatchIndex(state, 8).etag).not.toBe(mi.etag);
  });
});
