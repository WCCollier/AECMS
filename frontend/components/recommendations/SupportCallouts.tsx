import { safeHttpsUrl, type CalloutSettings } from '@/lib/recommendations';

const REL = 'noopener noreferrer';

interface Props {
  settings: CalloutSettings;
  /** Shows a compact "Suggest an update" button; omit when suggestions are unavailable. */
  onSuggest?: () => void;
}

/**
 * Slim one-to-two line chyron under the galaxy: support and Substack links from the
 * `recommendations.*` settings, plus the suggestion button. Always visible, even with the 3D web hidden.
 */
export function SupportCallouts({ settings, onSuggest }: Props) {
  const stripe = safeHttpsUrl(settings['recommendations.support_stripe_url']);
  const paid = safeHttpsUrl(settings['recommendations.support_substack_paid_url']);
  const substack = safeHttpsUrl(settings['recommendations.substack_url']);
  const link = 'font-semibold text-accent hover:underline';
  const dot = <span className="text-text-muted" aria-hidden="true">·</span>;
  return (
    <section aria-label="Support and follow" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border bg-surface px-4 py-1.5 text-[12.5px] leading-[18px]">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="text-text-muted" title={settings['recommendations.support_body']}>{settings['recommendations.support_heading']}</span>
        {stripe && <a href={stripe} target="_blank" rel={REL} className={link}>Give once</a>}
        {stripe && paid && dot}
        {paid && <a href={paid} target="_blank" rel={REL} className={link}>Paid Substack</a>}
        {(stripe || paid) && substack && dot}
        {substack && (
          <a href={substack} target="_blank" rel={REL} className="text-text-muted hover:text-accent hover:underline" title={settings['recommendations.substack_body']}>
            {settings['recommendations.substack_heading']}
          </a>
        )}
      </div>
      {onSuggest && (
        <button type="button" onClick={onSuggest} className="text-xs font-semibold text-accent hover:underline">
          Suggest an update
        </button>
      )}
    </section>
  );
}
