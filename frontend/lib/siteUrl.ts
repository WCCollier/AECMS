/**
 * The public address of the website, for links that leave the page: sitemap,
 * robots.txt, the RSS feed, structured data.
 *
 * It must never be the backend's address. `NEXT_PUBLIC_API_URL` is the backend
 * (on Cloud Run that is the *.run.app service URL), so it is deliberately not
 * consulted here.
 *
 * Order:
 *   1. SITE_URL                    (explicit; recommended)
 *   2. NEXT_PUBLIC_SITE_URL
 *   3. NEXT_PUBLIC_BASE_DOMAIN     (already set by the deploy workflow; a bare
 *                                   domain such as example.com is fine)
 *   4. the request's own host (X-Forwarded-Host / Host), so a deployment with
 *      none of the above still answers with the address it was reached on
 *   5. http://localhost:3000       (local development)
 */

export interface HeaderReader {
  get(name: string): string | null;
}

type Env = Record<string, string | undefined>;

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** "example.com", "https://example.com/" or "http://localhost:3000/x" → an origin, or null. */
export function toOrigin(value?: string | null): string | null {
  const v = value?.trim();
  if (!v) return null;
  const withScheme = /^https?:\/\//i.test(v) ? v : `${LOCAL.test(v) ? 'http' : 'https'}://${v}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    return null;
  }
}

export function resolveSiteUrl(env: Env, headers?: HeaderReader | null): string {
  for (const key of ['SITE_URL', 'NEXT_PUBLIC_SITE_URL', 'NEXT_PUBLIC_BASE_DOMAIN']) {
    const origin = toOrigin(env[key]);
    if (origin) return origin;
  }

  const host = headers?.get('x-forwarded-host')?.split(',')[0]?.trim() || headers?.get('host')?.trim();
  if (host) {
    const proto = headers?.get('x-forwarded-proto')?.split(',')[0]?.trim() || (LOCAL.test(host) ? 'http' : 'https');
    const origin = toOrigin(`${proto}://${host}`);
    if (origin) return origin;
  }

  return 'http://localhost:3000';
}

/** For server code. Reads the environment when the request is served, not when the site was built. */
export async function getSiteUrl(): Promise<string> {
  let hdrs: HeaderReader | null = null;
  try {
    const { headers } = await import('next/headers');
    hdrs = await headers();
  } catch {
    // Not inside a request (build time, tests): environment only.
  }
  return resolveSiteUrl(process.env as Env, hdrs);
}
