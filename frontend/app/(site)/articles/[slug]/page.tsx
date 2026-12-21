import type { Metadata } from 'next';
import { ArticlePageClient } from './ArticlePageClient';
import { JsonLd } from '@/components/JsonLd';
import { getSeoSettings, buildArticleMetadata } from '@/lib/seoMeta';
import { buildArticleSchema, buildBreadcrumbSchema } from '@/lib/jsonld';

// Stays dynamic on purpose: the path/slug is unbounded, and full-route ISR would store one
// rendered page per distinct URL a bot invents (the Cloud Run filesystem is RAM-backed).
// Backend data is still cached: the fetch below (60s) plus the backend's own anonymous cache.
export const dynamic = 'force-dynamic';

const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

async function getArticle(slug: string) {
  try {
    const res = await fetch(`${BACKEND}/articles/by-slug/${slug}`, { next: { revalidate: 60 } });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const [article, seo] = await Promise.all([getArticle(slug), getSeoSettings()]);
  if (!article) return { title: 'Article Not Found' };
  return buildArticleMetadata(article, seo, slug);
}

export default async function ArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [article, seo] = await Promise.all([getArticle(slug), getSeoSettings()]);

  return (
    <>
      {article && (
        <>
          <JsonLd data={buildArticleSchema(article, seo)} />
          <JsonLd data={buildBreadcrumbSchema([
            { name: seo.site_name || 'Home', url: seo.canonical_domain },
            { name: 'Articles', url: `${seo.canonical_domain}/articles` },
            { name: article.title },
          ])} />
        </>
      )}
      <ArticlePageClient />
    </>
  );
}
