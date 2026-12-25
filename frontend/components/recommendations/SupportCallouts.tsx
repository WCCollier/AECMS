import { safeHttpsUrl, type CalloutSettings } from '@/lib/recommendations';

const REL = 'noopener noreferrer';

/** Support and Substack calls to action, between the graph and the catalogue. */
export function SupportCallouts({ settings }: { settings: CalloutSettings }) {
  const stripe = safeHttpsUrl(settings['recommendations.support_stripe_url']);
  const paid = safeHttpsUrl(settings['recommendations.support_substack_paid_url']);
  const substack = safeHttpsUrl(settings['recommendations.substack_url']);
  const btn = 'inline-flex items-center rounded-lg px-3 py-1.5 text-sm font-medium transition-colors';
  return (
    <section aria-label="Support and follow" className="grid gap-4 md:grid-cols-2 my-8">
      <div className="rounded-xl border border-border bg-surface p-5">
        <h2 className="text-lg font-semibold">{settings['recommendations.support_heading']}</h2>
        <p className="mt-1 text-sm text-text-muted">{settings['recommendations.support_body']}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {stripe && (
            <a href={stripe} target="_blank" rel={REL} className={`${btn} bg-accent text-white hover:bg-accent/90`}>
              Give once
            </a>
          )}
          {paid && (
            <a href={paid} target="_blank" rel={REL} className={`${btn} border border-border hover:border-accent hover:text-accent`}>
              Paid Substack
            </a>
          )}
        </div>
      </div>
      <div className="rounded-xl border border-border bg-surface p-5">
        <h2 className="text-lg font-semibold">{settings['recommendations.substack_heading']}</h2>
        <p className="mt-1 text-sm text-text-muted">{settings['recommendations.substack_body']}</p>
        <div className="mt-3">
          {substack && (
            <a href={substack} target="_blank" rel={REL} className={`${btn} border border-border hover:border-accent hover:text-accent`}>
              Follow on Substack
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
