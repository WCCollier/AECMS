/**
 * HTTP cache headers for generated public files that are safe to share (no cookies, no per-user
 * content). Applied from next.config.mjs. `s-maxage` is for a CDN/proxy in front of the site;
 * Cloud Run itself does not cache.
 *
 * The RSS feed sets its own header in app/feed.xml/route.ts.
 */
export const PUBLIC_FILE_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

export const publicFileHeaders = [
  { source: '/sitemap.xml', headers: [{ key: 'Cache-Control', value: PUBLIC_FILE_CACHE_CONTROL }] },
  { source: '/robots.txt', headers: [{ key: 'Cache-Control', value: PUBLIC_FILE_CACHE_CONTROL }] },
];
