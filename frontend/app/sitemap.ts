import { articlePath, productPath } from '@/lib/routes';
import { getSiteUrl } from '@/lib/siteUrl';
import { fetchAllPages, pagePaths } from '@/lib/publicContent';
import type { MetadataRoute } from 'next';

// Read at request time: the public address comes from the runtime environment,
// which a build-time render would not have.
export const dynamic = 'force-dynamic';

const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

const when = (value?: string | null) => (value ? new Date(value) : undefined);

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [base, articles, products, pages] = await Promise.all([
    getSiteUrl(),
    fetchAllPages(BACKEND, '/articles?status=published'),
    fetchAllPages(BACKEND, '/products?status=published'),
    fetchAllPages(BACKEND, '/pages?status=published'),
  ]);

  // Anonymous requests only ever receive public items, so nothing private is listed.
  const paths = pagePaths(pages);
  const pageEntries: MetadataRoute.Sitemap = pages
    .filter((p: any) => p.slug !== '_home_' && p.visibility !== 'admin_only' && paths.has(p.id))
    .map((p: any) => ({
      url: `${base}${paths.get(p.id)}`,
      lastModified: when(p.updated_at),
      changeFrequency: 'monthly' as const,
      priority: 0.6,
    }));

  return [
    { url: base, changeFrequency: 'daily', priority: 1 },
    { url: `${base}/articles`, changeFrequency: 'daily', priority: 0.8 },
    { url: `${base}/shop`, changeFrequency: 'weekly', priority: 0.9 },
    { url: `${base}/recommendations`, changeFrequency: 'weekly', priority: 0.7 },
    ...pageEntries,
    ...articles.map((a: any) => ({
      url: `${base}${articlePath(a.slug)}`,
      lastModified: when(a.updated_at ?? a.published_at),
      changeFrequency: 'monthly' as const,
      priority: 0.7,
    })),
    ...products.map((p: any) => ({
      url: `${base}${productPath(p.slug)}`,
      lastModified: when(p.updated_at),
      changeFrequency: 'monthly' as const,
      priority: 0.8,
    })),
  ];
}
