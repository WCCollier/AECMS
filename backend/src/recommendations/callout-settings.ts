import { BadRequestException } from '@nestjs/common';

export const CALLOUT_DEFAULTS: Record<string, string> = {
  'recommendations.support_heading': 'Support Fantasy v Reality',
  'recommendations.support_body': 'If you enjoy this indie SF/F recommendations web, you can support the site directly.',
  'recommendations.support_stripe_url': 'https://buy.stripe.com/28E8wPdMedsi6a6aVF6g800',
  'recommendations.support_substack_paid_url': 'https://wccollier1.substack.com/subscribe',
  'recommendations.substack_heading': 'Follow on Substack',
  'recommendations.substack_body': 'Get new indie SF/F reviews, wave updates, and dispatches in your inbox.',
  'recommendations.substack_url': 'https://wccollier1.substack.com',
  'recommendations.suggestion_intro':
    "Found a new or updated recommendation from someone already in this graph? We'll check it out! Tell us where to find that person's recommendation and we'll go read it and update the graph.",
};

/** Per-key length caps (default 500). */
const MAX_LENGTH: Record<string, number> = { 'recommendations.suggestion_intro': 1000 };

export const CALLOUT_KEYS = Object.keys(CALLOUT_DEFAULTS);
const URL_KEYS = new Set(CALLOUT_KEYS.filter((k) => k.endsWith('_url')));
const HTML_TAG = /<\/?[a-z!][^>]*>/i;

const isHttps = (v: string) => {
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Keeps only the known recommendations.* keys and validates them. Empty values are kept:
 * an empty value reverts to the built-in default.
 */
export function sanitizeCalloutUpdates(updates: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(updates ?? {})) {
    if (!URL_KEYS.has(key) && !CALLOUT_KEYS.includes(key)) continue;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (typeof raw !== 'string') throw new BadRequestException(`${key} must be text`);
    if (value && URL_KEYS.has(key)) {
      if (value.length > 2048 || !isHttps(value)) throw new BadRequestException(`${key} must be an https:// URL`);
    } else if (value) {
      const max = MAX_LENGTH[key] ?? 500;
      if (value.length > max) throw new BadRequestException(`${key} is too long (${max} characters max)`);
      if (HTML_TAG.test(value)) throw new BadRequestException(`${key} must be plain text`);
    }
    out[key] = value;
  }
  return out;
}
