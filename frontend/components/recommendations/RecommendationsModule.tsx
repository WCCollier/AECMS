import { getCalloutSettings, getRecommendationsGraph, getTurnstileSiteKey, readingListFlag } from '@/lib/recommendations';
import { RecommendationsExplorer } from './RecommendationsExplorer';
import { SupportCallouts } from './SupportCallouts';
import type { Page } from '@/types';

/**
 * Server component mounted by the CMS page whose `module_key` is 'recommendations'.
 * The page row decides route, visibility, status and SEO; this only renders the body.
 * Data is fetched without credentials (the site's auth is Bearer-only), so the page
 * is rendered for anonymous requests; the API enforces the same visibility as the page.
 */
export async function RecommendationsModule({ page }: { page: Pick<Page, 'title'> }) {
  const [graph, callouts, turnstileSiteKey] = await Promise.all([getRecommendationsGraph(), getCalloutSettings(), getTurnstileSiteKey()]);
  const payload = graph.published ? graph.dataset?.payload : undefined;

  if (!payload) {
    return (
      <div>
        <div className="container mx-auto max-w-5xl px-4 py-10">
          <h1 className="text-3xl font-bold">{page.title}</h1>
          <p className="mt-4 rounded-xl border border-border bg-surface p-6 text-text-muted">The first recommendations web is still being built. Check back soon.</p>
        </div>
        <SupportCallouts settings={callouts} />
      </div>
    );
  }

  return (
    <RecommendationsExplorer
      title={page.title}
      payload={payload}
      callouts={callouts}
      turnstileSiteKey={turnstileSiteKey}
      wave={graph.dataset?.wave}
      readingList={readingListFlag(graph)}
    />
  );
}
