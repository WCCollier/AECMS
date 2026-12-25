'use client';

import { useMemo, useRef, useState } from 'react';
import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import type { RecNode } from '@/lib/recommendations';

interface Props {
  nodes: RecNode[];
  turnstileSiteKey: string | null;
  /** When shown in a dialog: adds Cancel / Close buttons. */
  onClose?: () => void;
}

/** Suggest a correction for a person in the graph. Rendered only when CAPTCHA is configured. */
export function SuggestionForm({ nodes, turnstileSiteKey, onClose }: Props) {
  const people = useMemo(() => nodes.filter((n) => n.type === 'author' || n.type === 'reviewer').sort((a, b) => a.name.localeCompare(b.name)), [nodes]);
  const [query, setQuery] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [token, setToken] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const turnstile = useRef<TurnstileInstance>(null);

  if (!turnstileSiteKey || people.length === 0) return null;

  const matches = people.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!nodeId) return setError('Choose a person first.');
    if (!url.trim() && !note.trim()) return setError('Add a link or a note.');
    if (url.trim() && !/^https:\/\//i.test(url.trim())) return setError('Links must start with https://');
    if (!token) return setError('Please complete the verification.');
    setState('sending');
    try {
      const res = await fetch('/api-proxy/recommendations/suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: nodeId,
          suggested_url: url.trim() || undefined,
          note: note.trim() || undefined,
          captchaToken: token,
          website: honeypot,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.message === 'string' ? body.message : 'Could not send your suggestion.');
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
        <p className="text-sm text-text-muted">Your suggestion was received and will be reviewed.</p>
        {onClose && <button type="button" onClick={onClose} className="mt-3 rounded-lg border border-border px-4 py-1.5 text-sm hover:border-accent hover:text-accent">Close</button>}
      </section>
    );
  }

  const field = 'w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-accent/40';
  return (
    <section aria-labelledby="suggest-heading" className="my-8 rounded-xl border border-border bg-surface p-5">
      <h2 id="suggest-heading" className="text-lg font-semibold">Suggest a correction or addition</h2>
      <form onSubmit={submit} className="mt-3 space-y-3">
        <div>
          <label htmlFor="rec-person-search" className="block text-sm font-medium mb-1">Person</label>
          <input id="rec-person-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search authors and reviewers" className={field} />
          <select aria-label="Person" value={nodeId} onChange={(e) => setNodeId(e.target.value)} size={Math.min(5, Math.max(2, matches.length))} className={`${field} mt-2`}>
            {matches.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.type})</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="rec-url" className="block text-sm font-medium mb-1">Link (optional, https://)</label>
          <input id="rec-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" maxLength={2048} className={field} />
        </div>
        <div>
          <label htmlFor="rec-note" className="block text-sm font-medium mb-1">Note (optional)</label>
          <textarea id="rec-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} className={field} />
        </div>
        {/* Honeypot: hidden from people, tempting to bots */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
          <label htmlFor="rec-website">Website</label>
          <input id="rec-website" type="text" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
        </div>
        <Turnstile
          ref={turnstile}
          siteKey={turnstileSiteKey}
          onSuccess={setToken}
          onError={() => setToken('')}
          onExpire={() => setToken('')}
        />
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <p className="text-xs text-text-muted">We store your suggestion and a hashed IP for spam control.</p>
        <button type="submit" disabled={state === 'sending'} className="rounded-lg bg-accent px-4 py-1.5 text-sm text-white hover:bg-accent/90 disabled:opacity-50">
          {state === 'sending' ? 'Sending…' : 'Send suggestion'}
        </button>
        {onClose && <button type="button" onClick={onClose} className="ml-2 rounded-lg border border-border px-4 py-1.5 text-sm hover:border-accent hover:text-accent">Cancel</button>}
      </form>
    </section>
  );
}
