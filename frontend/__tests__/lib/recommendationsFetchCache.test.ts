import { getCalloutSettings, getRecommendationsGraph } from '@/lib/recommendations';

/**
 * Regression: the Next.js Data Cache silently refuses entries over 2 MiB (base64-encoded, so ~1.5 MB of JSON) and
 * keeps serving the previous smaller entry. The graph grows past that, so it must bypass the Data Cache entirely.
 */
describe('recommendations fetch caching', () => {
  const realFetch = global.fetch;
  let calls: { url: string; init: any }[];

  beforeEach(() => {
    calls = [];
    global.fetch = jest.fn(async (url: any, init?: any) => {
      calls.push({ url: String(url), init });
      return { ok: true, json: async () => (String(url).includes('/graph') ? { published: true, dataset: null } : {}) } as any;
    }) as any;
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('fetches the graph with cache: no-store and no Data Cache revalidate window', async () => {
    const graph = await getRecommendationsGraph();
    expect(graph.published).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/recommendations\/graph$/);
    expect(calls[0].init.cache).toBe('no-store');
    expect(calls[0].init.next?.revalidate).toBeUndefined();
  });

  it('keeps the small callout settings on the 5-minute Data Cache', async () => {
    await getCalloutSettings();
    expect(calls[0].url).toMatch(/\/settings-public\/recommendations$/);
    expect(calls[0].init.next).toEqual({ revalidate: 300 });
    expect(calls[0].init.cache).toBeUndefined();
  });

  it('falls back to "not published" when the backend is down', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as any;
    await expect(getRecommendationsGraph()).resolves.toEqual({ published: false, dataset: null });
  });
});
