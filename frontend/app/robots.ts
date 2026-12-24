import { getSiteUrl } from '@/lib/siteUrl';
import type { MetadataRoute } from 'next';

// Read at request time so the Sitemap line carries the real public address.
export const dynamic = 'force-dynamic';

export default async function robots(): Promise<MetadataRoute.Robots> {
  const base = await getSiteUrl();
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/admin', '/api', '/api-proxy', '/checkout', '/order-confirmation', '/get/', '/confirm-delivery/'],
    },
    sitemap: `${base}/sitemap.xml`,
  };
}
