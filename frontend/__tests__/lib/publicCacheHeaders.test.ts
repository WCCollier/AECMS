import { publicFileHeaders, PUBLIC_FILE_CACHE_CONTROL } from '@/lib/publicCacheHeaders.mjs';
import fs from 'fs';
import path from 'path';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');

describe('public cache headers', () => {
  it('sitemap and robots are shareable and cached', () => {
    expect(publicFileHeaders.map((h) => h.source).sort()).toEqual(['/robots.txt', '/sitemap.xml']);
    expect(PUBLIC_FILE_CACHE_CONTROL).toMatch(/^public,.*s-maxage=3600/);
    expect(PUBLIC_FILE_CACHE_CONTROL).not.toMatch(/private|no-store/);
  });

  it('is wired into next.config', () => {
    expect(read('next.config.mjs')).toContain('publicFileHeaders');
  });
});

describe('route caching modes (guards against re-introducing leaks or losing the cache)', () => {
  const src = (p: string) => read(p);

  it('only the cookie-free index pages are full-route ISR', () => {
    for (const p of ['app/(site)/articles/page.tsx', 'app/(site)/shop/page.tsx']) {
      const s = src(p);
      expect(s).toMatch(/export const revalidate = 300/);
      expect(s).not.toMatch(/force-dynamic/);
      expect(s).not.toMatch(/next\/headers|cookies\(|headers\(/);
    }
  });

  it('personalized and unbounded-param routes stay dynamic', () => {
    for (const p of [
      'app/(site)/cart/page.tsx', 'app/(site)/checkout/page.tsx', 'app/(site)/account/page.tsx',
      'app/(site)/order-confirmation/page.tsx', 'app/(site)/[...slug]/page.tsx',
      'app/(site)/articles/[slug]/page.tsx', 'app/(site)/shop/[slug]/page.tsx', 'app/(site)/page.tsx',
    ]) expect(src(p)).toMatch(/dynamic = 'force-dynamic'/);
  });

  it('no ISR page reads cookies or request headers directly', () => {
    for (const p of ['app/layout.tsx', 'app/(site)/layout.tsx', 'components/layout/Footer.tsx', 'lib/seoMeta.ts']) {
      expect(src(p)).not.toMatch(/from 'next\/headers'|cookies\(\)/);
    }
  });
});
