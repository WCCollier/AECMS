import { fetchAllPages, pagePaths } from '@/lib/publicContent';

const listing = (total: number) => {
  const rows = Array.from({ length: total }, (_, i) => ({ id: `r${i}` }));
  return jest.fn(async (url: string) => {
    const page = Number(new URL(url).searchParams.get('page'));
    const limit = Number(new URL(url).searchParams.get('limit'));
    return {
      ok: true,
      json: async () => ({ data: rows.slice((page - 1) * limit, page * limit), meta: { total, total_pages: Math.ceil(total / limit) } }),
    };
  });
};

describe('fetchAllPages', () => {
  it('reads past the first 100 so nothing is dropped', async () => {
    const fetchImpl = listing(250);
    const all = await fetchAllPages('http://be', '/articles?status=published', { fetchImpl });
    expect(all).toHaveLength(250);
    expect(new Set(all.map((r: any) => r.id)).size).toBe(250);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls[0][0]).toBe('http://be/articles?status=published&page=1&limit=100');
  });

  it('stops after one request when everything fits', async () => {
    const fetchImpl = listing(7);
    expect(await fetchAllPages('http://be', '/products', { fetchImpl })).toHaveLength(7);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('http://be/products?page=1&limit=100');
  });

  it('copes with a bare-array listing and with failures', async () => {
    const bare = jest.fn(async () => ({ ok: true, json: async () => [{ id: 'a' }] }));
    expect(await fetchAllPages('http://be', '/pages', { fetchImpl: bare })).toEqual([{ id: 'a' }]);
    const down = jest.fn(async () => { throw new Error('down'); });
    expect(await fetchAllPages('http://be', '/pages', { fetchImpl: down })).toEqual([]);
    const bad = jest.fn(async () => ({ ok: false, json: async () => ({}) }));
    expect(await fetchAllPages('http://be', '/pages', { fetchImpl: bad })).toEqual([]);
  });
});

describe('pagePaths', () => {
  it('builds nested addresses from the hierarchy', () => {
    const paths = pagePaths([
      { id: '1', slug: 'about' },
      { id: '2', slug: 'bio', parent_id: '1' },
      { id: '3', slug: 'deep', parent_id: '2' },
    ]);
    expect(paths.get('1')).toBe('/about');
    expect(paths.get('2')).toBe('/about/bio');
    expect(paths.get('3')).toBe('/about/bio/deep');
  });

  it('leaves out a page whose parent is not public', () => {
    const paths = pagePaths([{ id: '2', slug: 'child', parent_id: 'hidden' }]);
    expect(paths.has('2')).toBe(false);
  });
});
