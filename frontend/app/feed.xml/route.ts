import { NextResponse } from 'next/server';
import { getSiteUrl } from '@/lib/siteUrl';
import { fetchAllPages } from '@/lib/publicContent';
import { buildFeedXml } from '@/lib/feed';

// Read at request time: the public address comes from the runtime environment.
export const dynamic = 'force-dynamic';

const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

async function publicSettings(name: 'seo' | 'general'): Promise<Record<string, string>> {
  try {
    const res = await fetch(`${BACKEND}/settings-public/${name}`, { next: { revalidate: 3600 } });
    return res.ok ? await res.json() : {};
  } catch {
    return {};
  }
}

export async function GET() {
  const [base, seo, general, articles] = await Promise.all([
    getSiteUrl(),
    publicSettings('seo'),
    publicSettings('general'),
    fetchAllPages(BACKEND, '/articles?status=published&sort_by=published_at&sort_order=desc'),
  ]);

  const title = seo['seo.site_name'] || general.site_title || 'AECMS';
  const description = seo['seo.site_description'] || general.tagline || title;

  return new NextResponse(buildFeedXml({ base, title, description, articles }), {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
    },
  });
}
