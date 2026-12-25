import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageRenderer } from '@/components/pages/PageRenderer';
import { JsonLd } from '@/components/JsonLd';
import { getSeoSettings, buildPageMetadata } from '@/lib/seoMeta';
import { buildBreadcrumbSchema } from '@/lib/jsonld';
import { isKnownNotFound, rememberNotFound } from '@/lib/notFoundCache';
import { getModule } from '@/lib/modules';
import type { Page } from '@/types';

// Stays dynamic on purpose: the path/slug is unbounded, and full-route ISR would store one
// rendered page per distinct URL a bot invents (the Cloud Run filesystem is RAM-backed).
// Backend data is still cached: the fetch below (60s) plus the backend's own anonymous cache.
export const dynamic = 'force-dynamic';

const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

async function getPageByPath(segments: string[]): Promise<Page | null> {
  try {
    const path = encodeURIComponent('/' + segments.join('/'));
    // generateMetadata and the page both look the path up; bots probe endless unknown paths.
    // Remember 404s briefly (30s) so those don't each cost a backend + database round trip.
    if (isKnownNotFound(path)) return null;
    const res = await fetch(`${BACKEND}/pages/by-path?path=${path}`, { next: { revalidate: 60 } });
    if (res.status === 404) rememberNotFound(path);
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string[] }> }): Promise<Metadata> {
  const { slug } = await params;
  const [page, seo] = await Promise.all([getPageByPath(slug ?? []), getSeoSettings()]);
  if (!page) return { title: 'Page Not Found' };
  return buildPageMetadata(page as any, seo, (slug ?? []).join('/'));
}

export default async function DynamicPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const [page, seo] = await Promise.all([getPageByPath(slug ?? []), getSeoSettings()]);

  if (!page || page.status !== 'published' || page.visibility === 'admin_only') {
    notFound();
  }

  // Module-backed pages: the module renders the body; the page row still owns route, visibility and SEO.
  const moduleKey = (page as any).module_key as string | null | undefined;
  const pageModule = getModule(moduleKey);
  if (moduleKey && !pageModule) notFound(); // a module this build does not ship: never render an empty body

  return (
    <>
      <JsonLd data={buildBreadcrumbSchema([
        { name: seo.site_name || 'Home', url: seo.canonical_domain },
        { name: (page as any).title },
      ])} />
      {pageModule ? <pageModule.Component page={page} /> : <PageRenderer page={page} />}
    </>
  );
}
