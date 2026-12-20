import { articlePath } from '@/lib/routes';

export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toRfc822(dateStr?: string | null): string {
  const d = dateStr ? new Date(dateStr) : new Date();
  return (Number.isNaN(d.getTime()) ? new Date() : d).toUTCString();
}

export interface FeedArticle {
  slug: string;
  title?: string;
  excerpt?: string | null;
  meta_description?: string | null;
  published_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/** RSS 2.0 for the site's published articles. `base` is the public site origin. */
export function buildFeedXml(opts: {
  base: string;
  title: string;
  description: string;
  articles: FeedArticle[];
}): string {
  const { base, title, description, articles } = opts;
  const lastBuildDate = toRfc822(articles[0]?.published_at || articles[0]?.updated_at);

  const items = articles
    .map((a) => {
      const link = `${base}${articlePath(a.slug)}`;
      return `    <item>
      <title>${escapeXml(a.title || '')}</title>
      <link>${escapeXml(link)}</link>
      <description>${escapeXml(a.excerpt || a.meta_description || '')}</description>
      <pubDate>${toRfc822(a.published_at || a.created_at)}</pubDate>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(base)}</link>
    <description>${escapeXml(description || title)}</description>
    <language>en-us</language>
    <lastBuildDate>${lastBuildDate}</lastBuildDate>
    <atom:link href="${escapeXml(base)}/feed.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>`;
}
