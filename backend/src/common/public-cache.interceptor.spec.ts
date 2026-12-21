import { Reflector } from '@nestjs/core';
import { of, lastValueFrom } from 'rxjs';
import { PublicCacheInterceptor, PUBLIC_CACHE_KEY, PUBLIC_CACHE_MAX_ENTRIES } from './public-cache.interceptor';

function setup() {
  const reflector = new Reflector();
  const interceptor = new PublicCacheInterceptor(reflector);
  const handler = () => undefined;
  const run = async (
    req: { method?: string; url?: string; headers?: Record<string, string> },
    body: unknown,
    opts: { ttl?: number | undefined; status?: number } = { ttl: 60 },
  ) => {
    const headers: Record<string, string> = {};
    const res: any = {
      statusCode: opts.status ?? 200,
      setHeader: (k: string, v: string) => { headers[k] = v; },
      vary: (v: string) => { headers.Vary = headers.Vary ? `${headers.Vary}, ${v}` : v; },
    };
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: any) =>
      key === PUBLIC_CACHE_KEY ? opts.ttl : undefined);
    const ctx: any = {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => PublicCacheInterceptor,
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', headers: {}, url: '/x', originalUrl: req.url ?? '/x', ...req }),
        getResponse: () => res,
      }),
    };
    const downstream = jest.fn(() => of(body));
    const out = await lastValueFrom(interceptor.intercept(ctx, { handle: downstream } as any));
    return { out, headers, downstream };
  };
  return { run };
}

describe('PublicCacheInterceptor', () => {
  it('serves the second anonymous GET from memory and sends public cache headers', async () => {
    const { run } = setup();
    const a = await run({ url: '/articles?page=1' }, { n: 1 });
    expect(a.headers['Cache-Control']).toBe('public, max-age=0, s-maxage=60, stale-while-revalidate=300');
    expect(a.headers.Vary).toContain('Authorization');
    const b = await run({ url: '/articles?page=1' }, { n: 2 });
    expect(b.out).toEqual({ n: 1 });
    expect(b.downstream).not.toHaveBeenCalled();
  });

  it('keys on the full URL, so different queries do not share entries', async () => {
    const { run } = setup();
    await run({ url: '/articles?page=1' }, { n: 1 });
    const other = await run({ url: '/articles?page=2' }, { n: 2 });
    expect(other.out).toEqual({ n: 2 });
  });

  it('never caches or shares a request that carries credentials', async () => {
    const { run } = setup();
    await run({ url: '/pages/nav' }, { items: ['public'] }); // anonymous fills the cache
    const authed = await run({ url: '/pages/nav', headers: { authorization: 'Bearer abc' } }, { items: ['public', 'private'] });
    expect(authed.out).toEqual({ items: ['public', 'private'] }); // not the cached anonymous body
    expect(authed.downstream).toHaveBeenCalled();
    expect(authed.headers['Cache-Control']).toBe('private, no-store');
    // …and the authenticated body was not stored for later anonymous callers
    const anon = await run({ url: '/pages/nav' }, { items: ['fresh'] });
    expect(anon.out).toEqual({ items: ['public'] });
  });

  it('does not cache even an invalid Authorization header', async () => {
    const { run } = setup();
    const r = await run({ url: '/a', headers: { authorization: 'Bearer junk' } }, { n: 1 });
    expect(r.headers['Cache-Control']).toBe('private, no-store');
    const again = await run({ url: '/a', headers: { authorization: 'Bearer junk' } }, { n: 2 });
    expect(again.downstream).toHaveBeenCalled();
  });

  it('ignores routes without @PublicCache', async () => {
    const { run } = setup();
    const a = await run({ url: '/cart' }, { n: 1 }, { ttl: undefined });
    expect(a.headers['Cache-Control']).toBeUndefined();
    const b = await run({ url: '/cart' }, { n: 2 }, { ttl: undefined });
    expect(b.out).toEqual({ n: 2 });
  });

  it('does not store non-2xx responses', async () => {
    const { run } = setup();
    await run({ url: '/e' }, { n: 1 }, { ttl: 60, status: 404 });
    const b = await run({ url: '/e' }, { n: 2 });
    expect(b.out).toEqual({ n: 2 });
  });

  it('a write clears the cache immediately', async () => {
    const { run } = setup();
    await run({ url: '/articles' }, { n: 1 });
    await run({ method: 'PATCH', url: '/articles/1' }, { ok: true }, { ttl: undefined });
    const b = await run({ url: '/articles' }, { n: 2 });
    expect(b.out).toEqual({ n: 2 });
  });

  it('expires after the TTL', async () => {
    jest.useFakeTimers();
    try {
      const { run } = setup();
      await run({ url: '/t' }, { n: 1 });
      jest.advanceTimersByTime(61_000);
      const b = await run({ url: '/t' }, { n: 2 });
      expect(b.out).toEqual({ n: 2 });
    } finally { jest.useRealTimers(); }
  });

  it('stays bounded under a flood of unique URLs', async () => {
    const { run } = setup();
    for (let i = 0; i < PUBLIC_CACHE_MAX_ENTRIES + 50; i++) await run({ url: `/q?x=${i}` }, { i });
    const oldest = await run({ url: '/q?x=0' }, { i: 'new' });
    expect(oldest.downstream).toHaveBeenCalled(); // evicted
  });
});
