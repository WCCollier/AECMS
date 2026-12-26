/**
 * What an agent token may ever hold. This is the ceiling: even an Owner's token
 * is limited to these. Publishing, deleting, users, orders, settings and
 * moderation are deliberately absent (Phase 30: drafts only, no deletion).
 * Tightening a list here also tightens tokens that already exist.
 */
export type AgentEndpoint = 'customer' | 'backstage';

export const AGENT_ALLOWED_CAPABILITIES: Record<AgentEndpoint, readonly string[]> = {
  customer: [
    'comment.article',
    'comment.product',
    'review.article',
    'review.product',
    'comment.edit.own',
  ],
  backstage: [
    'article.create',
    'article.edit.own',
    'page.create',
    'page.edit',
    'product.create',
    'product.edit.own',
    'recommendations.submit', // dataset drafts + read visitor suggestions; never publish
    'sing_along.submit', // sing-along song drafts; never publish
  ],
};

export const AGENT_ENDPOINTS = Object.keys(AGENT_ALLOWED_CAPABILITIES) as AgentEndpoint[];

export function isAgentEndpoint(value: string): value is AgentEndpoint {
  return value in AGENT_ALLOWED_CAPABILITIES;
}

/** Only the allowed capabilities survive. */
export function clampAgentCapabilities(endpoint: AgentEndpoint, requested: readonly string[]): string[] {
  const allowed = new Set(AGENT_ALLOWED_CAPABILITIES[endpoint]);
  return [...new Set(requested)].filter((c) => allowed.has(c));
}
