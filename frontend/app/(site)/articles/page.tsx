import { Suspense } from 'react';
import type { Metadata } from 'next';
import { LatestPageClient } from './LatestPageClient';
import { getSeoSettings } from '@/lib/seoMeta';

// Full-route ISR: the server part is only metadata + a client shell (no cookies/headers,
// no per-user data — the list loads client-side). Rebuilt at most every 5 minutes.
export const revalidate = 300;

export async function generateMetadata(): Promise<Metadata> {
  const seo = await getSeoSettings();
  return {
    title: 'Articles',
    description: seo.site_description || `Articles from ${seo.site_name}`,
    openGraph: {
      title: `Articles | ${seo.site_name}`,
      description: seo.site_description || `Articles from ${seo.site_name}`,
      siteName: seo.site_name,
      type: 'website',
    },
  };
}

export default function LatestPage() {
  // Suspense is required for prerendering: the client reads the query string (?tag=…).
  return (
    <Suspense fallback={null}>
      <LatestPageClient />
    </Suspense>
  );
}
