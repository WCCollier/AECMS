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
  const configured = configuredSiteUrl(env);
  if (configured) return configured;

  const host = headers?.get('x-forwarded-host')?.split(',')[0]?.trim() || headers?.get('host')?.trim();
  if (host) {
    const proto = headers?.get('x-forwarded-proto')?.split(',')[0]?.trim() || (LOCAL.test(host) ? 'http' : 'https');
    const origin = toOrigin(`${proto}://${host}`);
    if (origin) return origin;
  }

  return 'http://localhost:3000';
}

/** The configured public origin (steps 1–3), or null when only the request can tell. */
export function configuredSiteUrl(env: Env): string | null {
  for (const key of ['SITE_URL', 'NEXT_PUBLIC_SITE_URL', 'NEXT_PUBLIC_BASE_DOMAIN']) {
    const origin = toOrigin(env[key]);
    if (origin) return origin;
  }
  return null;
}

/**
 * For server code. Reads the environment when the request is served, not when the site was built.
 *
 * The request's headers are consulted only when nothing is configured. Reading them makes the
 * calling page dynamic (never cached), which is exactly right: an address taken from the
 * request must never be stored and served to visitors of another domain. So a configured
 * address keeps pages cacheable (ISR); an unconfigured one keeps them per-request.
 */
export async function getSiteUrl(): Promise<string> {
  const configured = configuredSiteUrl(process.env as Env);
  if (configured) return configured;

  let hdrs: HeaderReader | null = null;
  try {
    const { headers } = await import('next/headers');
    hdrs = await headers();
  } catch (err) {
    // Next's own control-flow errors (opting the page into dynamic rendering) carry a
    // `digest` and must propagate; swallowing one would cache a page built without the host.
    if (typeof (err as { digest?: unknown })?.digest === 'string') throw err;
    // Otherwise: not inside a request (tests, scripts) — environment only.
  }
  return resolveSiteUrl(process.env as Env, hdrs);
}
