/** @jest-environment node */
import sitemap from '@/app/sitemap';
import robots from '@/app/robots';
import { GET as feed } from '@/app/feed.xml/route';
import { buildFeedXml } from '@/lib/feed';

const RUN_APP = 'https://aecms-backend-24rv6y54cq-uc.a.run.app';
const SITE = 'https://fantasyvreality.com';

// A backend with N published articles that serves them 100 at a time, like the real API.
function fakeBackend(counts: { articles: number; products: number }) {
  const articles = Array.from({ length: counts.articles }, (_, i) => ({
    id: `a${i}`, slug: `article-${i}`, title: `Article ${i}`, excerpt: `About ${i} & more`,
    published_at: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString(),
    updated_at: '2026-06-01T00:00:00Z',
  }));
  const products = Array.from({ length: counts.products }, (_, i) => ({ id: `p${i}`, slug: `product-${i}`, updated_at: '2026-06-01T00:00:00Z' }));
  const pages = [
    { id: 'pg1', slug: 'about', visibility: 'public', updated_at: '2026-06-01T00:00:00Z' },
    { id: 'pg2', slug: 'bio', parent_id: 'pg1', visibility: 'public' },
    { id: 'pg3', slug: '_home_', visibility: 'public' },
    { id: 'pg4', slug: 'orphan', parent_id: 'not-listed', visibility: 'public' },
    { id: 'pg5', slug: 'recs', parent_id: 'pg1', visibility: 'public', module_key: 'recommendations' },
  ];
  const paged = (rows: any[], url: URL) => {
    const page = Number(url.searchParams.get('page') ?? 1);
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 20), 100);
    return { data: rows.slice((page - 1) * limit, page * limit), meta: { total: rows.length, total_pages: Math.ceil(rows.length / limit) } };
  };
  return jest.fn(async (input: any) => {
    const url = new URL(String(input));
    const body =
      url.pathname === '/articles' ? paged(articles, url)
      : url.pathname === '/products' ? paged(products, url)
      : url.pathname === '/pages' ? paged(pages, url)
      : url.pathname === '/settings-public/seo' ? { 'seo.site_name': 'Fantasy v Reality', 'seo.site_description': 'Stories & worlds' }
      : url.pathname === '/settings-public/general' ? { site_title: 'Site Title', tagline: 'A tagline' }
      : null;
    return { ok: body !== null, json: async () => body };
  });
}

const realFetch = global.fetch;
const env = { ...process.env };

beforeEach(() => {
  process.env.SITE_URL = SITE;
  // The deployed frontend has the backend's address in these two; they must never leak into output.
  process.env.NEXT_PUBLIC_API_URL = RUN_APP;
  process.env.BACKEND_URL = RUN_APP;
});
afterEach(() => {
  global.fetch = realFetch;
  process.env = { ...env };
});

describe('sitemap.xml', () => {
  it('lists every published article, product and page on the public site, never the backend', async () => {
    global.fetch = fakeBackend({ articles: 250, products: 120 }) as any;
    const urls = (await sitemap()).map((e) => e.url);

    expect(urls.every((u) => u.startsWith(SITE))).toBe(true);
    expect(urls.some((u) => u.includes('run.app'))).toBe(false);
    expect(urls).toEqual(expect.arrayContaining([SITE, `${SITE}/articles`, `${SITE}/shop`]));
    expect(urls.filter((u) => u.includes('article-'))).toHaveLength(250);
    expect(urls.filter((u) => u.includes('product-'))).toHaveLength(120);
  });

  it('lists nested pages by their full path and leaves out the home slug and unreachable pages', async () => {
    global.fetch = fakeBackend({ articles: 1, products: 1 }) as any;
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls).toContain(`${SITE}/about`);
    expect(urls).toContain(`${SITE}/about/bio`);
    expect(urls.some((u) => u.includes('_home_') || u.includes('orphan'))).toBe(false);
  });

  it('lists a module-backed page once, at its configured path, with no hard-coded /recommendations entry', async () => {
    global.fetch = fakeBackend({ articles: 1, products: 1 }) as any;
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.filter((u) => u === `${SITE}/about/recs`)).toHaveLength(1);
    expect(urls).not.toContain(`${SITE}/recommendations`);
  });
});

describe('robots.txt', () => {
  it('points Sitemap at the public site, not the backend', async () => {
    const r = await robots();
    expect(r.sitemap).toBe(`${SITE}/sitemap.xml`);
    expect(JSON.stringify(r)).not.toContain('run.app');
  });
});

describe('feed.xml', () => {
  it('uses the public site address, the site title and description, and every published article', async () => {
    global.fetch = fakeBackend({ articles: 77, products: 0 }) as any;
    const xml = await (await feed()).text();

    expect(xml).not.toContain('run.app');
    expect(xml).toContain(`<link>${SITE}</link>`);
    expect(xml).toContain(`<atom:link href="${SITE}/feed.xml"`);
    expect(xml).toContain('<title>Fantasy v Reality</title>');
    expect(xml).toContain('<description>Stories &amp; worlds</description>');
    expect((xml.match(/<item>/g) ?? []).length).toBe(77);
    expect(xml).toContain(`<guid isPermaLink="true">${SITE}/articles/article-0</guid>`);
  });

  it('falls back to the general site title when no SEO name is set', () => {
    const xml = buildFeedXml({ base: SITE, title: 'Site Title', description: '', articles: [] });
    expect(xml).toContain('<description>Site Title</description>');
  });

  it('does not put authors or emails in the feed', async () => {
    global.fetch = fakeBackend({ articles: 3, products: 0 }) as any;
    const xml = await (await feed()).text();
    expect(xml).not.toMatch(/@|author|email/i);
  });
});
