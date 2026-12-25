import type { Metadata } from 'next';
import { getSeoSettings } from '@/lib/seoMeta';
import { getCalloutSettings, getRecommendationsGraph, getTurnstileSiteKey } from '@/lib/recommendations';
import { RecommendationsExplorer } from '@/components/recommendations/RecommendationsExplorer';
import { SupportCallouts } from '@/components/recommendations/SupportCallouts';
import { SuggestionForm } from '@/components/recommendations/SuggestionForm';

// Full-route ISR; the published dataset changes rarely.
export const revalidate = 300;

export async function generateMetadata(): Promise<Metadata> {
  const seo = await getSeoSettings();
  const title = 'Indie SF/F Recommendations';
  const description = 'A web of indie science fiction and fantasy: who recommends whom, with sources.';
  return {
    title,
    description,
    alternates: { canonical: `${seo.canonical_domain}/recommendations` },
    openGraph: { title: `${title} | ${seo.site_name}`, description, siteName: seo.site_name, type: 'website' },
  };
}

export default async function RecommendationsPage() {
  const [graph, callouts, turnstileSiteKey] = await Promise.all([getRecommendationsGraph(), getCalloutSettings(), getTurnstileSiteKey()]);
  const payload = graph.published ? graph.dataset?.payload : undefined;
  const calloutNode = <SupportCallouts settings={callouts} />;

  return (
    <div className="container mx-auto max-w-5xl px-4 py-10">
      <header className="mb-6">
        <h1 className="text-3xl font-bold">Indie SF/F Recommendations</h1>
        <p className="mt-2 text-text-muted">
          Who recommends whom in indie science fiction and fantasy. Every link in the web points to the review or post it came from.
          {graph.dataset && <> Wave {graph.dataset.wave}.</>}
        </p>
      </header>

      {payload ? (
        <>
          <RecommendationsExplorer payload={payload} callouts={calloutNode} />
          <SuggestionForm nodes={payload.nodes} turnstileSiteKey={turnstileSiteKey} />
        </>
      ) : (
        <>
          <p className="rounded-xl border border-border bg-surface p-6 text-text-muted">The first recommendations web is still being built. Check back soon.</p>
          {calloutNode}
        </>
      )}
    </div>
  );
}
