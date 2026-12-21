/**
 * The visible social links in the site footer, built from the SEO settings the
 * owner already fills in (Settings → SEO → Author Identity):
 *   seo.author_twitter   X handle (@name) or an x.com / twitter.com address
 *   seo.author_youtube   YouTube channel address
 *   seo.author_same_as   other profile addresses, one per line (Substack, Instagram, …)
 */

export interface SocialLink {
  label: string;
  url: string;
}

const KNOWN_HOSTS: Record<string, string> = {
  'x.com': 'X',
  'twitter.com': 'X',
  'youtube.com': 'YouTube',
  'youtu.be': 'YouTube',
  'substack.com': 'Substack',
  'instagram.com': 'Instagram',
  'facebook.com': 'Facebook',
  'goodreads.com': 'Goodreads',
  'amazon.com': 'Amazon',
  'tiktok.com': 'TikTok',
  'bsky.app': 'Bluesky',
  'threads.net': 'Threads',
  'linkedin.com': 'LinkedIn',
};

function parseHttps(value: string): URL | null {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

const bareHost = (u: URL) => u.hostname.replace(/^(www|m|mobile)\./i, '').toLowerCase();

function labelFor(u: URL): string {
  const host = bareHost(u);
  if (KNOWN_HOSTS[host]) return KNOWN_HOSTS[host];
  // name.substack.com and similar
  const parent = Object.keys(KNOWN_HOSTS).find((h) => host.endsWith(`.${h}`));
  return parent ? KNOWN_HOSTS[parent] : host;
}

/** "@WCCollier1", "WCCollier1" or "https://x.com/WCCollier1" → "https://x.com/WCCollier1" (or null). */
export function xUrl(value?: string | null): string | null {
  const v = value?.trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) {
    const u = parseHttps(v);
    return u && ['x.com', 'twitter.com'].includes(bareHost(u)) ? u.toString() : null;
  }
  const handle = v.replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(handle) ? `https://x.com/${handle}` : null;
}

export function buildSocialLinks(seo: {
  author_twitter?: string | null;
  author_youtube?: string | null;
  author_same_as?: string | null;
}): SocialLink[] {
  const links: SocialLink[] = [];
  const seen = new Set<string>();
  const add = (label: string, url: string) => {
    const key = url.replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ label, url });
  };

  const x = xUrl(seo.author_twitter);
  if (x) add('X', x);

  const yt = seo.author_youtube ? parseHttps(seo.author_youtube) : null;
  if (yt) add('YouTube', yt.toString());

  for (const line of (seo.author_same_as ?? '').split(/\r?\n/)) {
    const u = parseHttps(line);
    if (u) add(labelFor(u), u.toString());
  }
  return links;
}
