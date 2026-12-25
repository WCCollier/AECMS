/**
 * Hygiene for visitor-supplied text and reference links. Suggestions are pointers only:
 * we never fetch these URLs server-side, but we still refuse anything that could point
 * at internal infrastructure or hide its destination, because the owner and the bot open them.
 */

/** Plain text: control characters and HTML tags removed, whitespace collapsed, length capped. */
export function sanitizePlainText(input: string, maxLen: number): string {
  const cleaned = String(input ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLen).trim();
}

export type UrlCheck = { ok: true; url: string; normalizedUrl: string } | { ok: false; error: string };

const SHORTENERS = ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'rb.gy', 'shorturl.at', 'buff.ly', 'cutt.ly'];
const TRACKING_PARAM = /^(utm_.*|fbclid|gclid|ref)$/i;

function isPrivateIPv4(a: number, b: number): boolean {
  return (
    a === 0 || // 0.0.0.0/8 unspecified
    a === 10 || // RFC1918
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) || // RFC1918
    (a === 192 && b === 168) || // RFC1918
    a >= 224 // multicast + reserved (224.0.0.0/4, 240.0.0.0/4)
  );
}

/** Hostname after WHATWG parsing: IPv4 literals (even hex/octal/integer forms) arrive dotted. */
function hostError(rawHost: string): string | null {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  const bad = 'That link points to a private or non-public address.';

  if (host.startsWith('[')) {
    // Any IPv6 literal is refused: loopback, unspecified, ULA, link-local, IPv4-mapped (and
    // NAT64/6to4 forms that can embed private IPv4) are all unsafe, and real references use names.
    return bad;
  }

  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    return isPrivateIPv4(a, b) ? bad : null;
  }

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return bad;
  if (!host.includes('.')) return bad;
  // A purely numeric / hex last label is an IP spelling, not a real top-level domain.
  const tld = host.slice(host.lastIndexOf('.') + 1);
  if (/^(\d+|0x[0-9a-f]*)$/i.test(tld)) return bad;

  if (SHORTENERS.some((s) => host === s || host.endsWith(`.${s}`))) {
    return 'URL shorteners are not accepted. Please paste the full link.';
  }
  return null;
}

export function validateAndNormalizeReferenceUrl(raw: string): UrlCheck {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { ok: false, error: 'Add a reference link.' };
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { ok: false, error: 'That is not a valid link. It must start with https://' };
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'The link must be an https:// URL.' };
  if (u.username || u.password) return { ok: false, error: 'Links with embedded credentials are not accepted.' };
  const err = hostError(u.hostname);
  if (err) return { ok: false, error: err };

  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k));
  params.sort(([ak, av], [bk, bv]) => (ak === bk ? av.localeCompare(bv) : ak.localeCompare(bk)));
  const n = new URL(u.toString());
  n.hash = '';
  // An explicit :443 is already dropped by the URL parser; other ports are kept.
  n.search = '';
  for (const [k, v] of params) n.searchParams.append(k, v);
  if (n.pathname.length > 1) n.pathname = n.pathname.replace(/\/+$/, '') || '/';
  return { ok: true, url: u.toString(), normalizedUrl: n.toString() };
}

/** Normalizes a stored edge URL for comparison; null when it is not a usable https URL. */
export function normalizeUrlForCompare(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return null;
    const r = validateAndNormalizeReferenceUrl(raw);
    if (r.ok) return r.normalizedUrl;
    // Existing graph URLs may fail hygiene (e.g. shorteners); still compare them by shape.
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}
