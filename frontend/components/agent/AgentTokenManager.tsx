'use client';

import { useState, FormEvent } from 'react';
import useSWR from 'swr';
import type { AxiosInstance } from 'axios';
import { Copy, Check } from 'lucide-react';

interface TokenRow {
  id: string;
  name: string;
  capabilities: string[];
  expires_at: string;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

/** Plain-words labels for what a bot token can be allowed to do. */
const CAP_LABELS: Record<string, string> = {
  'comment.article': 'Comment on articles',
  'comment.product': 'Comment on products',
  'review.article': 'Review articles',
  'review.product': 'Review products',
  'comment.edit.own': 'Edit its own comments',
  'article.create': 'Create article drafts',
  'article.edit.own': 'Edit its own article drafts',
  'page.create': 'Create page drafts',
  'page.edit': 'Edit page drafts',
  'product.create': 'Create product drafts',
  'product.edit.own': 'Edit its own product drafts',
};

const fmt = (s: string | null) => (s ? new Date(s).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

interface Props {
  /** The axios instance for this session: `api` (customer) or `adminApi` (backstage). */
  client: AxiosInstance;
  endpoint: 'customer' | 'backstage';
  /** Customer connections re-check the password; backstage ones a fresh authenticator code. */
  stepUp: 'password' | 'totp';
  /** Use the dark backstage look instead of the site theme. */
  dark?: boolean;
}

/**
 * Create and revoke the tokens the owner's bot uses. A new token is shown once.
 * Shared by the account page (customer connection) and the backstage panel.
 */
export function AgentTokenManager({ client, endpoint, stepUp, dark }: Props) {
  const fetcher = (url: string) => client.get(url).then((r) => r.data);
  const { data: opts } = useSWR<{ capabilities: string[] }>(`/agent-tokens/options`, fetcher);
  const { data: tokens, mutate } = useSWR<TokenRow[]>(`/agent-tokens/${endpoint}`, fetcher);

  const [name, setName] = useState('');
  const [days, setDays] = useState(90);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const available = opts?.capabilities ?? [];
  const chosen = picked ?? available;
  const url = typeof window !== 'undefined' ? `${window.location.origin}/api-proxy/mcp/${endpoint}` : '';

  const cls = dark
    ? { box: 'bg-neutral-900 border border-neutral-800 rounded-lg p-4', input: 'bg-neutral-950 border border-neutral-700 rounded px-3 py-1.5 text-sm text-neutral-100', muted: 'text-neutral-400', text: 'text-neutral-200', btn: 'bg-neutral-100 text-neutral-900 rounded px-3 py-1.5 text-sm font-medium disabled:opacity-50', link: 'text-red-400 hover:underline' }
    : { box: 'border border-border rounded-lg p-4', input: 'bg-background border border-border rounded px-3 py-1.5 text-sm', muted: 'text-foreground/50', text: 'text-foreground/80', btn: 'bg-accent text-white rounded px-3 py-1.5 text-sm font-medium disabled:opacity-50', link: 'text-red-500 hover:underline' };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body: Record<string, unknown> = { name, capabilities: chosen, expires_in_days: days };
      body[stepUp === 'password' ? 'password' : 'totp_code'] = secret;
      const { data } = await client.post(`/agent-tokens/${endpoint}`, body);
      setCreated({ token: data.token, name: data.name });
      setName('');
      setSecret('');
      await mutate();
    } catch (err: any) {
      const m = err?.response?.data?.message;
      setError(Array.isArray(m) ? m.join(', ') : m ?? 'Could not create the token');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (t: TokenRow) => {
    if (!window.confirm(`Revoke "${t.name}"? The bot using it will stop working immediately.`)) return;
    setError('');
    try {
      await client.delete(`/agent-tokens/${endpoint}/${t.id}`);
      await mutate();
    } catch (err: any) {
      setError(err?.response?.data?.message ?? 'Could not revoke the token');
    }
  };

  const copy = async () => {
    if (!created) return;
    await navigator.clipboard.writeText(created.token);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const now = Date.now();
  const status = (t: TokenRow) => (t.revoked_at ? 'Revoked' : new Date(t.expires_at).getTime() <= now ? 'Expired' : 'Active');

  return (
    <div className={`space-y-4 text-sm ${cls.text}`}>
      <p className={cls.muted}>
        Connect your bot with a token. Address to give it: <code className="select-all">{url}</code> (send the token as a Bearer token).
        {endpoint === 'backstage'
          ? ' This connection can write drafts only. It cannot publish or delete anything.'
          : ' This connection acts as you in the customer-facing site: it can read public content and post comments and reviews as you.'}
      </p>

      {created && (
        <div className={`${cls.box} space-y-2`}>
          <p className="font-semibold">Token for “{created.name}”. Copy it now; it will not be shown again.</p>
          <code className="block break-all select-all">{created.token}</code>
          <button type="button" onClick={copy} className={`${cls.btn} inline-flex items-center gap-2`}>
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" onClick={() => setCreated(null)} className={`ml-3 ${cls.muted} hover:underline`}>Done</button>
        </div>
      )}

      <form onSubmit={create} className={`${cls.box} space-y-3`}>
        <h3 className="font-semibold">New token</h3>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1">Name
            <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Grok Bot" className={cls.input} />
          </label>
          <label className="flex flex-col gap-1">Expires after (days)
            <input type="number" min={1} max={365} value={days} onChange={(e) => setDays(Number(e.target.value))} className={`${cls.input} w-28`} />
          </label>
        </div>
        <fieldset className="space-y-1">
          <legend className="mb-1">It may</legend>
          {!opts && <p className={cls.muted}>Loading…</p>}
          {opts && available.length === 0 && <p className={cls.muted}>Your account does not hold any capability a bot token can carry.</p>}
          {available.map((c) => (
            <label key={c} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(c)}
                onChange={(e) => setPicked(e.target.checked ? [...chosen, c] : chosen.filter((x) => x !== c))}
              />
              {CAP_LABELS[c] ?? c}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1 max-w-xs">
          {stepUp === 'password' ? 'Confirm with your password' : 'Confirm with a current authenticator code'}
          <input
            required
            type={stepUp === 'password' ? 'password' : 'text'}
            inputMode={stepUp === 'password' ? undefined : 'numeric'}
            autoComplete={stepUp === 'password' ? 'current-password' : 'one-time-code'}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            className={cls.input}
          />
        </label>
        {error && <p className="text-red-500">{error}</p>}
        <button type="submit" disabled={busy || chosen.length === 0} className={cls.btn}>{busy ? 'Creating…' : 'Create token'}</button>
      </form>

      <div className="space-y-2">
        <h3 className="font-semibold">Tokens</h3>
        {tokens && tokens.length === 0 && <p className={cls.muted}>None yet.</p>}
        {tokens?.map((t) => (
          <div key={t.id} className={`${cls.box} flex flex-wrap items-start justify-between gap-3`}>
            <div>
              <p className="font-medium">{t.name} <span className={cls.muted}>· {status(t)}</span></p>
              <p className={cls.muted}>
                Created {fmt(t.created_at)} · Expires {fmt(t.expires_at)} · Last used {fmt(t.last_used_at)}
              </p>
              <p className={cls.muted}>{t.capabilities.map((c) => CAP_LABELS[c] ?? c).join(', ')}</p>
            </div>
            {status(t) === 'Active' && <button type="button" onClick={() => revoke(t)} className={cls.link}>Revoke</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
