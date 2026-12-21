import { Suspense } from 'react';
import type { Metadata } from 'next';
import { ShopPageClient } from './ShopPageClient';
import { getSeoSettings } from '@/lib/seoMeta';

// Full-route ISR (see articles/page.tsx). Cart and prices load client-side.
export const revalidate = 300;

export async function generateMetadata(): Promise<Metadata> {
  const seo = await getSeoSettings();
  return {
    title: 'Shop',
    description: seo.site_description || `Books and services from ${seo.site_name}`,
    openGraph: {
      title: `Shop | ${seo.site_name}`,
      description: seo.site_description || `Books and services from ${seo.site_name}`,
      siteName: seo.site_name,
      type: 'website',
    },
  };
}

export default function ShopPage() {
  // Suspense is required for prerendering: the client reads the query string (?tag=…).
  return (
    <Suspense fallback={null}>
      <ShopPageClient />
    </Suspense>
  );
}
