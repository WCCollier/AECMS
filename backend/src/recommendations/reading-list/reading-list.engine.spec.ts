import { GraphEngine } from '../graph-engine.service';
import { RecommendationsController } from '../recommendations.controller';
import golden from '../__fixtures__/graph-envelope-1a9b29e.json';

const engine = (value: unknown, fail = false) => {
  const settings: any = { getEffective: jest.fn(async () => { if (fail) throw new Error('db down'); return value; }) };
  return new GraphEngine({} as any, settings, []);
};

describe('reading-list kill switch value (GraphEngine)', () => {
  it.each([['on', 'on'], ['owner', 'owner'], ['off', 'off'], ['', 'off'], ['garbage', 'off'], [undefined, 'off']])('key %j -> %s', async (raw, mode) => {
    expect(await engine(raw).getReadingListMode()).toBe(mode);
  });
  it('fails closed (off) when the setting cannot be read', async () => {
    expect(await engine('on', true).getReadingListMode()).toBe('off');
  });
});

describe('public graph envelope features (PRD 17, 9.4)', () => {
  const make = (mode: string) => {
    const service: any = {
      getPublicGraph: jest.fn().mockResolvedValue(golden),
      getReadingListMode: jest.fn().mockResolvedValue(mode),
      assertBackingPageAccess: jest.fn().mockResolvedValue({ page: {}, cacheable: true }),
    };
    return new RecommendationsController(service, {} as any, { canAny: jest.fn().mockResolvedValue(false) } as any);
  };
  it.each(['off', 'owner', 'on'])('adds features.reading_list=%s and nothing else', async (mode) => {
    const body: any = await make(mode).graph(undefined, { setHeader: jest.fn() });
    const { features, ...rest } = body;
    expect(features).toEqual({ reading_list: mode });
    // Kill switch off is invisible: the rest of the envelope is the PR 0 / base-commit golden, byte for byte.
    expect(JSON.stringify(rest)).toBe(JSON.stringify(golden));
  });
  it('is the same for every caller (cache-safe)', async () => {
    const c = make('on');
    const anon = await c.graph(undefined, { setHeader: jest.fn() });
    const member = await c.graph({ id: 'u1' }, { setHeader: jest.fn() });
    expect((anon as any).features).toEqual((member as any).features);
  });
});

describe('match index self-heal (GraphEngine.matchIndexFor)', () => {
  const prisma = (row: any, nodes: any[] = []) => {
    const upsert = jest.fn();
    return {
      upsert,
      p: {
        recommendationPublishedGraph: { findUnique: jest.fn().mockResolvedValue(row), upsert },
        recommendationNode: { findMany: jest.fn().mockResolvedValue(nodes) },
        recommendationNodeSlugAlias: { findMany: jest.fn().mockResolvedValue([]) },
        recommendationIdentifier: { findMany: jest.fn().mockResolvedValue([]) },
        recommendationEdge: { findMany: jest.fn().mockResolvedValue([]) },
        recommendationShortlistGroup: { findMany: jest.fn().mockResolvedValue([]) },
        recommendationShortlistItem: { findMany: jest.fn().mockResolvedValue([]) },
      } as any,
    };
  };
  const d = (hasBook = true) => ({ id: 'ds1', wave: 2, payload: { nodes: hasBook ? [{ type: 'book' }] : [] } });

  it('serves the stored row when it belongs to the published dataset', async () => {
    const { p, upsert } = prisma({ dataset_id: 'ds1', etag: 'e1', body: { books: [{ uid: 'x' }] } });
    expect(await new GraphEngine(p, {} as any, []).matchIndexFor(d())).toEqual({ etag: 'e1', body: { books: [{ uid: 'x' }] } });
    expect(upsert).not.toHaveBeenCalled();
  });
  it('rebuilds and writes only the match_index row when stale', async () => {
    const node = { id: 'n1', slug: 'a-book', kind: 'book', name: 'A Book', author_name: 'X Y', status: 'active', metadata: {}, sort_order: 0 };
    const { p, upsert } = prisma({ dataset_id: 'old', etag: 'e0', body: {} }, [node]);
    const r = await new GraphEngine(p, {} as any, []).matchIndexFor(d());
    expect(r?.body.books).toHaveLength(1);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].where).toEqual({ key: 'match_index' });
  });
  it('returns null (not ready) when the tables are empty but the dataset has books, and never writes', async () => {
    const { p, upsert } = prisma(null, []);
    expect(await new GraphEngine(p, {} as any, []).matchIndexFor(d())).toBeNull();
    expect(upsert).not.toHaveBeenCalled();
  });
});
