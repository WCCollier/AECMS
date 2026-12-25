/** @jest-environment node */
import { getModule, MODULES } from '@/lib/modules';

jest.mock('@/components/recommendations/RecommendationsModule', () => ({ RecommendationsModule: function RecommendationsModuleMock() { return null; } }));
jest.mock('@/components/sing-along/SingAlongModule', () => ({ SingAlongModule: function SingAlongModuleMock() { return null; } }));
jest.mock('@/components/pages/PageRenderer', () => ({ PageRenderer: function PageRendererMock() { return null; } }));
jest.mock('@/components/JsonLd', () => ({ JsonLd: function JsonLdMock() { return null; } }));
jest.mock('@/lib/seoMeta', () => ({
  getSeoSettings: jest.fn().mockResolvedValue({ site_name: 'S', canonical_domain: 'https://s.test', site_description: '', og_default_image: '' }),
  buildPageMetadata: jest.requireActual('@/lib/seoMeta').buildPageMetadata,
}));
jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));

import DynamicPage, { generateMetadata } from '@/app/(site)/[...slug]/page';
import { RecommendationsModule } from '@/components/recommendations/RecommendationsModule';
import { SingAlongModule } from '@/components/sing-along/SingAlongModule';
import { PageRenderer } from '@/components/pages/PageRenderer';

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

const page = (over: any = {}) => ({
  id: 'p', title: 'Indie Recs', slug: 'recs', status: 'published', visibility: 'public', content: '{}',
  meta_title: 'Custom SEO title', meta_description: 'Custom description', og_image_url: 'https://img.test/o.png', ...over,
});
const serve = (p: any, status = 200) => {
  global.fetch = jest.fn(async () => ({ ok: status === 200, status, json: async () => p })) as any;
};
const flat = (el: any): any[] => (el && el.props ? [el, ...[].concat(el.props.children ?? []).flatMap(flat)] : []);
let n = 0;
const segs = () => ['recs-' + ++n]; // unique path each time: the not-found memo is per path

describe('module registry', () => {
  it('maps recommendations to its server component and nothing else', () => {
    expect(getModule('recommendations')!.Component).toBe(RecommendationsModule);
    expect(getModule('sing-along')!.Component).toBe(SingAlongModule);
    expect(getModule(null)).toBeNull();
    expect(getModule('nope')).toBeNull();
    expect(getModule('constructor')).toBeNull(); // no prototype lookups
    expect(Object.keys(MODULES)).toEqual(['recommendations', 'sing-along']);
  });
});

describe('catch-all route dispatch', () => {
  it('renders the module for a module-backed page, not the TipTap renderer', async () => {
    serve(page({ module_key: 'recommendations' }));
    const tree = flat(await DynamicPage({ params: Promise.resolve({ slug: segs() }) }));
    expect(tree.some((e) => e.type === RecommendationsModule)).toBe(true);
    expect(tree.some((e) => e.type === PageRenderer)).toBe(false);
  });

  it('renders the sing-along module for its module-backed page', async () => {
    serve(page({ module_key: 'sing-along' }));
    const tree = flat(await DynamicPage({ params: Promise.resolve({ slug: segs() }) }));
    expect(tree.some((e) => e.type === SingAlongModule)).toBe(true);
    expect(tree.some((e) => e.type === PageRenderer)).toBe(false);
  });

  it('renders ordinary pages with the page renderer', async () => {
    serve(page());
    const tree = flat(await DynamicPage({ params: Promise.resolve({ slug: segs() }) }));
    expect(tree.some((e) => e.type === PageRenderer)).toBe(true);
  });

  it('404s for a module key this build does not ship, and for unpublished or admin-only pages', async () => {
    serve(page({ module_key: 'ghost' }));
    await expect(DynamicPage({ params: Promise.resolve({ slug: segs() }) })).rejects.toThrow('NEXT_NOT_FOUND');
    serve(page({ module_key: 'recommendations', status: 'draft' }));
    await expect(DynamicPage({ params: Promise.resolve({ slug: segs() }) })).rejects.toThrow('NEXT_NOT_FOUND');
    serve(page({ module_key: 'recommendations', visibility: 'admin_only' }));
    await expect(DynamicPage({ params: Promise.resolve({ slug: segs() }) })).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('takes metadata from the CMS page row: title, description, image and canonical path', async () => {
    serve(page({ module_key: 'recommendations' }));
    const meta: any = await generateMetadata({ params: Promise.resolve({ slug: ['library', 'recs'] }) });
    expect(meta.title).toBe('Custom SEO title');
    expect(meta.description).toBe('Custom description');
    expect(meta.alternates.canonical).toBe('https://s.test/library/recs');
    expect(meta.openGraph.images[0].url).toBe('https://img.test/o.png');
  });
});
