/** Shared types and helpers for the public /recommendations page (FR-022). */

export type NodeType = 'reviewer' | 'author' | 'book';
export type EdgeType = 'full-review' | 'explicit-recommendation' | 'blurb' | 'passing-mention' | 'authorship';
export type SourceStatus = 'live' | 'archived' | 'dead-no-archive' | 'unverified';

export interface RecNode {
  id: string;
  /** Immutable node id (Phase 32). Absent in dataset mode; never rely on it. */
  uid?: string;
  type: NodeType;
  name: string;
  author?: string;
  publisher?: string;
  genre?: string;
  tone?: string;
  cautions?: string;
  first_seen?: string;
  indie_status: 'indie' | 'small-press' | 'trad-exception' | 'unknown';
  hop: number;
  url?: string;
  public_note?: string;
}

export interface RecEdge {
  id: string;
  from: string;
  to: string;
  relation: 'reviewed-positively' | 'recommends' | 'blurbed' | 'co-publishes';
  edge_type: EdgeType;
  platform?: string;
  source_url: string;
  archive_url?: string;
  source_status?: SourceStatus;
  date_found: string;
  public_note?: string;
}

export interface RecShortlistGroup {
  reader_type: string;
  blurb?: string;
  items: { node_id: string; why: string; quote?: string; source_url?: string }[];
}

export interface RecPayload {
  schema_version: 1;
  generated_at: string;
  wave: number;
  seeds: string[];
  nodes: RecNode[];
  edges: RecEdge[];
  shortlist?: RecShortlistGroup[];
}

/** Public tri-state of `recommendations.reading_list`: a rendering hint only, every endpoint enforces the key itself. */
export type ReadingListFlag = 'off' | 'owner' | 'on';

export interface RecGraphResponse {
  published: boolean;
  /** Absent before Phase 32 PR 1 and in cached pages: treated as `off`. */
  features?: { reading_list?: string };
  dataset: null | { id: string; wave: number; generated_at: string; published_at: string | null; payload: RecPayload; stats: unknown };
}

/** Missing or unrecognised means `off`. */
export function readingListFlag(graph: Pick<RecGraphResponse, 'features'> | null | undefined): ReadingListFlag {
  const v = graph?.features?.reading_list;
  return v === 'owner' || v === 'on' ? v : 'off';
}

export const CALLOUT_DEFAULTS = {
  'recommendations.support_heading': 'Support Fantasy v Reality',
  'recommendations.support_body': 'If you enjoy this indie SF/F recommendations web, you can support the site directly.',
  'recommendations.support_stripe_url': 'https://buy.stripe.com/28E8wPdMedsi6a6aVF6g800',
  'recommendations.support_substack_paid_url': 'https://wccollier1.substack.com/subscribe',
  'recommendations.substack_heading': 'Follow on Substack',
  'recommendations.substack_body': 'Get new indie SF/F reviews, wave updates, and dispatches in your inbox.',
  'recommendations.substack_url': 'https://wccollier1.substack.com',
  'recommendations.suggestion_intro':
    "Found a new or updated recommendation from someone already in this graph? We'll check it out! Tell us where to find that person's recommendation and we'll go read it and update the graph.",
} as const;

export type CalloutSettings = Record<keyof typeof CALLOUT_DEFAULTS, string>;

const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

/**
 * Small public JSON read through the Next.js Data Cache (5 minutes).
 *
 * Never use this for a payload that can approach 1.5 MB: the Data Cache stores the body base64-encoded and
 * silently refuses any entry over 2 MiB, and the entry it already holds for that URL is then served stale forever.
 */
async function getJson<T>(path: string, init: RequestInit & { next?: { revalidate?: number } } = { next: { revalidate: 300 } }): Promise<T | null> {
  try {
    const res = await fetch(`${BACKEND}${path}`, init);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * The published graph is intentionally NOT put in the Next.js Data Cache. It grows with every wave (about 1.8 MB at
 * 2,200 nodes; the backend allows up to 5 MiB), and Next refuses to cache an entry over 2 MiB after base64 encoding
 * (about 1.5 MB of JSON) without any log in production, while leaving the previous, smaller entry in place to be
 * served stale indefinitely. The backend already caches this endpoint (60 s in memory, plus Cache-Control).
 */
export async function getRecommendationsGraph(): Promise<RecGraphResponse> {
  return (await getJson<RecGraphResponse>('/recommendations/graph', { cache: 'no-store' })) ?? { published: false, dataset: null };
}

export async function getCalloutSettings(): Promise<CalloutSettings> {
  const data = (await getJson<Partial<CalloutSettings>>('/settings-public/recommendations')) ?? {};
  const out = { ...CALLOUT_DEFAULTS } as CalloutSettings;
  for (const k of Object.keys(CALLOUT_DEFAULTS) as (keyof CalloutSettings)[]) {
    if (typeof data[k] === 'string' && data[k]) out[k] = data[k] as string;
  }
  return out;
}

export async function getTurnstileSiteKey(): Promise<string | null> {
  const data = await getJson<{ turnstile_site_key: string | null }>('/settings-public/captcha');
  return data?.turnstile_site_key || null;
}

/** Only https links are ever rendered as links. */
export function safeHttpsUrl(value?: string | null): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function sourceDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export interface SourceLinkModel {
  unavailable: boolean;
  primary: { label: string; href: string; domain: string } | null;
  secondary: { label: string; href: string; domain: string } | null;
}

/** Decides which links an edge shows, from its source_status. */
export function sourceLinkModel(edge: Pick<RecEdge, 'source_url' | 'archive_url' | 'source_status'>): SourceLinkModel {
  const source = safeHttpsUrl(edge.source_url);
  const archive = safeHttpsUrl(edge.archive_url);
  const link = (label: string, href: string) => ({ label, href, domain: sourceDomain(href) });

  if (edge.source_status === 'dead-no-archive') {
    return { unavailable: true, primary: null, secondary: archive ? link('Archived copy', archive) : null };
  }
  if (edge.source_status === 'archived' && archive) {
    return { unavailable: false, primary: link('Archived source', archive), secondary: source ? link('Original link', source) : null };
  }
  return {
    unavailable: false,
    primary: source ? link('Source', source) : null,
    secondary: archive ? link('Archived copy', archive) : null,
  };
}

export const EDGE_LABEL: Record<RecEdge['relation'], string> = {
  'reviewed-positively': 'reviewed positively',
  recommends: 'recommends',
  blurbed: 'blurbed',
  'co-publishes': 'wrote',
};
