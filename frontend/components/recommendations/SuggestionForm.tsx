'use client';

import { useMemo, useRef, useState } from 'react';
import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import { CALLOUT_DEFAULTS, type RecNode } from '@/lib/recommendations';

interface Props {
  nodes: RecNode[];
  turnstileSiteKey: string | null;
  /** Amplifying text under the dialog title; the default is used when empty. */
  intro?: string;
  /** When shown in a dialog: adds Cancel / Close buttons. */
  onClose?: () => void;
}

/** Suggest a recommendation pointer: book, author, who recommended it, and where to check. */
export function SuggestionForm({ nodes, turnstileSiteKey, intro, onClose }: Props) {
  const anchors = useMemo(
    () => Array.from(new Set(nodes.filter((n) => n.type === 'author' || n.type === 'reviewer').map((n) => n.name))).sort((a, b) => a.localeCompare(b)),
    [nodes],
  );
  const [bookTitle, setBookTitle] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [recommendedBy, setRecommendedBy] = useState('');
  const [url, setUrl] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [company, setCompany] = useState('');
  const [token, setToken] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const turnstile = useRef<TurnstileInstance>(null);

  if (!turnstileSiteKey) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!bookTitle.trim() || !authorName.trim() || !recommendedBy.trim()) return setError("Please fill in the recommended book's title, its author and who is recommending it.");
    if (!url.trim()) return setError('Add a link to where the recommendation can be found.');
    if (!/^https:\/\//i.test(url.trim())) return setError('Links must start with https://');
    if (!token) return setError('Please complete the verification.');
    setState('sending');
    try {
      const res = await fetch('/api-proxy/recommendations/suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          book_title: bookTitle.trim(),
          author_name: authorName.trim(),
          recommended_by: recommendedBy.trim(),
          reference_url: url.trim(),
          captchaToken: token,
          website: honeypot,
          company,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const detail = Array.isArray(body.message) ? body.message[0] : body.message;
        const fallback =
          res.status === 409
            ? 'That recommendation has already been suggested or is already in the graph.'
            : res.status === 429
              ? 'Too many suggestions from your connection. Please try again later.'
              : res.status === 400
                ? 'Please check the link and the fields, then try again.'
                : 'Could not send your suggestion.';
        throw new Error(typeof detail === 'string' && detail ? detail : fallback);
      }
      setState('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send your suggestion.');
      setState('idle');
      setToken('');
      turnstile.current?.reset();
    }
  };

  if (state === 'done') {
    return (
      <section aria-labelledby="suggest-heading" className="my-8 rounded-xl border border-border bg-surface p-5">
        <h2 id="suggest-heading" className="text-lg font-semibold">Thank you</h2>
        <p className="text-sm text-text-muted">Your pointer is queued for automated review against the existing graph. Nothing is published until it has been checked.</p>
        {onClose && <button type="button" onClick={onClose} className="mt-3 rounded-lg border border-border px-4 py-1.5 text-sm hover:border-accent hover:text-accent">Close</button>}
      </section>
    );
  }

  const field = 'w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-accent/40';
  return (
    <section aria-labelledby="suggest-heading" className="my-8 rounded-xl border border-border bg-surface p-5">
      <h2 id="suggest-heading" className="text-lg font-semibold">Suggest a recommendation</h2>
      <p className="mt-1 text-sm text-text-muted">{intro?.trim() || CALLOUT_DEFAULTS['recommendations.suggestion_intro']}</p>
      <form onSubmit={submit} className="mt-3 space-y-3">
        <div>
          <label htmlFor="rec-book-title" className="block text-sm font-medium mb-1">Recommended book&apos;s title</label>
          <input id="rec-book-title" type="text" required value={bookTitle} onChange={(e) => setBookTitle(e.target.value)} maxLength={200} className={field} />
        </div>
        <div>
          <label htmlFor="rec-author-name" className="block text-sm font-medium mb-1">Recommended book&apos;s author</label>
          <input id="rec-author-name" type="text" required value={authorName} onChange={(e) => setAuthorName(e.target.value)} maxLength={150} className={field} />
        </div>
        <div>
          <label htmlFor="rec-recommended-by" className="block text-sm font-medium mb-1">Being recommended by</label>
          <input
            id="rec-recommended-by"
            type="text"
            required
            list="rec-anchor-names"
            value={recommendedBy}
            onChange={(e) => setRecommendedBy(e.target.value)}
            maxLength={150}
            placeholder="An author or reviewer already in the graph"
            autoComplete="off"
            className={field}
          />
          <datalist id="rec-anchor-names">
            {anchors.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <div>
          <label htmlFor="rec-url" className="block text-sm font-medium mb-1">Where to find the <em>recommendation</em> (not the book itself!) - (https://)</label>
          <input id="rec-url" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" maxLength={2048} className={field} />
        </div>
        {/* Honeypots: hidden from people, tempting to bots */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
          <label htmlFor="rec-website">Website</label>
          <input id="rec-website" type="text" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
          <label htmlFor="rec-company">Company</label>
          <input id="rec-company" type="text" name="company" tabIndex={-1} autoComplete="off" value={company} onChange={(e) => setCompany(e.target.value)} />
        </div>
        <Turnstile
          ref={turnstile}
          siteKey={turnstileSiteKey}
          onSuccess={setToken}
          onError={() => setToken('')}
          onExpire={() => setToken('')}
        />
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <p className="text-xs text-text-muted">We store your suggestion and a hashed IP for spam control. Links are checked against the existing graph, never fetched blindly.</p>
        <button type="submit" disabled={state === 'sending'} className="rounded-lg bg-accent px-4 py-1.5 text-sm text-white hover:bg-accent/90 disabled:opacity-50">
          {state === 'sending' ? 'Sending…' : 'Send suggestion'}
        </button>
        {onClose && <button type="button" onClick={onClose} className="ml-2 rounded-lg border border-border px-4 py-1.5 text-sm hover:border-accent hover:text-accent">Cancel</button>}
      </form>
    </section>
  );
}
