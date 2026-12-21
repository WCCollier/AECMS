import { resolveSiteUrl, toOrigin } from '@/lib/siteUrl';

const hdrs = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });
const RUN_APP = 'https://aecms-backend-24rv6y54cq-uc.a.run.app';

describe('toOrigin', () => {
  it.each([
    ['example.com', 'https://example.com'],
    ['https://example.com/', 'https://example.com'],
    ['https://example.com/some/path?x=1', 'https://example.com'],
    ['localhost:3000', 'http://localhost:3000'],
    ['http://localhost:3000/', 'http://localhost:3000'],
  ])('%s -> %s', (input, expected) => expect(toOrigin(input)).toBe(expected));

  it('rejects empty and nonsense', () => {
    expect(toOrigin('')).toBeNull();
    expect(toOrigin(undefined)).toBeNull();
    expect(toOrigin('http://')).toBeNull();
  });
});

describe('resolveSiteUrl', () => {
  it('prefers SITE_URL', () => {
    expect(resolveSiteUrl({ SITE_URL: 'https://a.example', NEXT_PUBLIC_SITE_URL: 'https://b.example', NEXT_PUBLIC_BASE_DOMAIN: 'c.example' })).toBe('https://a.example');
  });

  it('then NEXT_PUBLIC_SITE_URL, then the bare domain the deploy workflow already sets', () => {
    expect(resolveSiteUrl({ NEXT_PUBLIC_SITE_URL: 'https://b.example/', NEXT_PUBLIC_BASE_DOMAIN: 'c.example' })).toBe('https://b.example');
    expect(resolveSiteUrl({ NEXT_PUBLIC_BASE_DOMAIN: 'fantasyvreality.com' })).toBe('https://fantasyvreality.com');
  });

  it('never uses the backend address, even when it is the only variable set', () => {
    expect(resolveSiteUrl({ NEXT_PUBLIC_API_URL: RUN_APP, BACKEND_URL: RUN_APP })).not.toContain('run.app');
    expect(resolveSiteUrl({ NEXT_PUBLIC_API_URL: RUN_APP }, hdrs({ host: 'fantasyvreality.com' }))).toBe('https://fantasyvreality.com');
  });

  it('falls back to the address the request arrived on', () => {
    expect(resolveSiteUrl({}, hdrs({ host: 'site.example' }))).toBe('https://site.example');
    expect(resolveSiteUrl({}, hdrs({ 'x-forwarded-host': 'public.example, internal', 'x-forwarded-proto': 'https', host: 'internal:8080' }))).toBe('https://public.example');
    expect(resolveSiteUrl({}, hdrs({ host: 'localhost:3000' }))).toBe('http://localhost:3000');
  });

  it('uses localhost with no information at all', () => {
    expect(resolveSiteUrl({})).toBe('http://localhost:3000');
  });
});

import { configuredSiteUrl, getSiteUrl } from '@/lib/siteUrl';

describe('configuredSiteUrl / getSiteUrl (cache safety)', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; jest.resetModules(); jest.dontMock('next/headers'); });

  it('is null when nothing is configured, so only the request can answer', () => {
    expect(configuredSiteUrl({})).toBeNull();
    expect(configuredSiteUrl({ NEXT_PUBLIC_BASE_DOMAIN: 'example.com' })).toBe('https://example.com');
  });

  it('never reads request headers when an address is configured (page stays cacheable)', async () => {
    process.env.NEXT_PUBLIC_BASE_DOMAIN = 'example.com';
    const headers = jest.fn(() => { throw new Error('headers() must not be called'); });
    jest.doMock('next/headers', () => ({ headers }));
    await expect(getSiteUrl()).resolves.toBe('https://example.com');
    expect(headers).not.toHaveBeenCalled();
  });

  it("propagates Next's dynamic-rendering signal instead of swallowing it", async () => {
    delete process.env.SITE_URL; delete process.env.NEXT_PUBLIC_SITE_URL; delete process.env.NEXT_PUBLIC_BASE_DOMAIN;
    const signal = Object.assign(new Error('Dynamic server usage'), { digest: 'DYNAMIC_SERVER_USAGE' });
    jest.doMock('next/headers', () => ({ headers: async () => { throw signal; } }));
    await expect(getSiteUrl()).rejects.toBe(signal);
  });

  it('falls back quietly outside a request (no digest)', async () => {
    delete process.env.SITE_URL; delete process.env.NEXT_PUBLIC_SITE_URL; delete process.env.NEXT_PUBLIC_BASE_DOMAIN;
    jest.doMock('next/headers', () => ({ headers: async () => { throw new Error('outside request scope'); } }));
    await expect(getSiteUrl()).resolves.toBe('http://localhost:3000');
  });
});
