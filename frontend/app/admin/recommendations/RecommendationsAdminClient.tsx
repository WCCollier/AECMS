'use client';

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import adminApi from '@/lib/adminApi';
import { getErrorMessage } from '@/lib/api';
import { CALLOUT_DEFAULTS } from '@/lib/recommendations';

const fetcher = (url: string) => adminApi.get(url).then((r) => r.data);

type Tab = 'datasets' | 'callouts' | 'suggestions';

interface DatasetRow {
  id: string;
  wave: number;
  status: 'draft' | 'published' | 'archived';
  generated_at: string;
  published_at: string | null;
  created_at: string;
  stats: { nodes: number; edges: number } | null;
  diff_vs_published: { node_delta: number; edge_delta: number; nodes_added: number; nodes_removed: number } | null;
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
const btn = 'rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50';
const primary = `${btn} bg-accent text-white hover:bg-accent/90`;
const secondary = `${btn} border border-border hover:border-accent hover:text-accent`;

function Datasets() {
  const { data, mutate } = useSWR<DatasetRow[]>('/recommendations/admin/datasets', fetcher);
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage({ kind: 'ok', text: ok });
      await mutate();
    } catch (e) {
      setMessage({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const upload = () => {
    let body: unknown;
    try {
      body = JSON.parse(json);
    } catch {
      setMessage({ kind: 'error', text: 'That is not valid JSON.' });
      return;
    }
    return run(async () => {
      await adminApi.post('/recommendations/admin/datasets', body);
      setJson('');
    }, 'Draft saved.');
  };

  const onFile = async (file?: File) => {
    if (file) setJson(await file.text());
  };

  const publish = (d: DatasetRow) => {
    if (!window.confirm(`Publish wave ${d.wave}? It replaces the live graph for all visitors.`)) return;
    return run(() => adminApi.post(`/recommendations/admin/datasets/${d.id}/publish`), 'Published.');
  };
  const remove = (d: DatasetRow) => {
    if (!window.confirm(`Delete this draft of wave ${d.wave}?`)) return;
    return run(() => adminApi.delete(`/recommendations/admin/datasets/${d.id}`), 'Draft deleted.');
  };

  return (
    <div className="space-y-6">
      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-red-500' : 'text-green-600'}`}>
          {message.text}
        </p>
      )}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left">
            <tr><th className="p-2">Wave</th><th className="p-2">Status</th><th className="p-2">Size</th><th className="p-2">Change vs live</th><th className="p-2">Created</th><th className="p-2" /></tr>
          </thead>
          <tbody>
            {(data ?? []).map((d) => (
              <tr key={d.id} className="border-t border-border">
                <td className="p-2">{d.wave}</td>
                <td className="p-2 capitalize">{d.status}</td>
                <td className="p-2">{d.stats ? `${d.stats.nodes} nodes · ${d.stats.edges} edges` : '—'}</td>
                <td className="p-2">
                  {d.diff_vs_published
                    ? `${signed(d.diff_vs_published.node_delta)} nodes, ${signed(d.diff_vs_published.edge_delta)} edges (${d.diff_vs_published.nodes_added} added, ${d.diff_vs_published.nodes_removed} removed)`
                    : '—'}
                </td>
                <td className="p-2">{new Date(d.created_at).toLocaleDateString()}</td>
                <td className="p-2 text-right space-x-2 whitespace-nowrap">
                  {d.status === 'draft' && (
                    <>
                      <button type="button" className={primary} disabled={busy} onClick={() => publish(d)}>Publish</button>
                      <button type="button" className={secondary} disabled={busy} onClick={() => remove(d)}>Delete</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {data && data.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-text-muted">No datasets yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="space-y-2">
        <h2 className="font-semibold">Upload JSON</h2>
        <p className="text-sm text-text-muted">The bot normally submits drafts itself. Use this to upload one by hand. It is saved as a draft, not published.</p>
        <input type="file" accept="application/json,.json" aria-label="Dataset file" onChange={(e) => onFile(e.target.files?.[0])} className="text-sm" />
        <textarea aria-label="Dataset JSON" value={json} onChange={(e) => setJson(e.target.value)} rows={8} placeholder="Paste dataset JSON" className="w-full rounded-lg border border-border bg-background p-2 font-mono text-xs" />
        <button type="button" className={primary} disabled={busy || !json.trim()} onClick={upload}>Save as draft</button>
      </div>
    </div>
  );
}

const CALLOUT_FIELDS: { key: keyof typeof CALLOUT_DEFAULTS; label: string; multiline?: boolean }[] = [
  { key: 'recommendations.support_heading', label: 'Support heading' },
  { key: 'recommendations.support_body', label: 'Support text', multiline: true },
  { key: 'recommendations.support_stripe_url', label: 'Support link (Stripe)' },
  { key: 'recommendations.support_substack_paid_url', label: 'Paid Substack link' },
  { key: 'recommendations.substack_heading', label: 'Substack heading' },
  { key: 'recommendations.substack_body', label: 'Substack text', multiline: true },
  { key: 'recommendations.substack_url', label: 'Substack link' },
];

function Callouts() {
  const { data } = useSWR<Record<string, string>>('/settings-public/recommendations', fetcher);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const value = (k: string) => edits[k] ?? data?.[k] ?? CALLOUT_DEFAULTS[k as keyof typeof CALLOUT_DEFAULTS];

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await adminApi.patch('/settings/recommendations', { updates: Object.fromEntries(CALLOUT_FIELDS.map((f) => [f.key, value(f.key)])) });
      setMessage({ kind: 'ok', text: 'Saved.' });
    } catch (e) {
      setMessage({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const field = 'w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm';
  return (
    <div className="max-w-2xl space-y-3">
      <p className="text-sm text-text-muted">Plain text only. Links must start with https://. Clear a field to go back to its default.</p>
      {CALLOUT_FIELDS.map((f) => (
        <div key={f.key}>
          <label htmlFor={f.key} className="mb-1 block text-sm font-medium">{f.label}</label>
          {f.multiline ? (
            <textarea id={f.key} rows={2} maxLength={500} value={value(f.key)} onChange={(e) => setEdits({ ...edits, [f.key]: e.target.value })} className={field} />
          ) : (
            <input id={f.key} type="text" value={value(f.key)} onChange={(e) => setEdits({ ...edits, [f.key]: e.target.value })} className={field} />
          )}
        </div>
      ))}
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-red-500' : 'text-green-600'}`}>{message.text}</p>}
      <button type="button" className={primary} disabled={saving} onClick={save}>Save callouts</button>
    </div>
  );
}

interface SuggestionRow {
  id: string;
  node_id: string;
  node_name: string | null;
  suggested_url: string | null;
  note: string | null;
  status: string;
  created_at: string;
}

const STATUSES = ['new', 'reviewed', 'applied', 'dismissed'];

function Suggestions() {
  const [filter, setFilter] = useState('');
  const key = `/recommendations/admin/suggestions${filter ? `?status=${filter}` : ''}`;
  const { data, mutate } = useSWR<{ data: SuggestionRow[]; total: number }>(key, fetcher);
  const [error, setError] = useState<string | null>(null);

  const setStatus = async (id: string, status: string) => {
    setError(null);
    try {
      await adminApi.patch(`/recommendations/admin/suggestions/${id}`, { status });
      await mutate();
    } catch (e) {
      setError(getErrorMessage(e));
    }
  };

  const exportCsv = async () => {
    setError(null);
    try {
      const res = await adminApi.get('/recommendations/admin/suggestions/export.csv', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'recommendation-suggestions.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(getErrorMessage(e));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <select aria-label="Status filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm">
          <option value="">All</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button type="button" className={secondary} onClick={exportCsv}>Export CSV</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      <p className="text-xs text-text-muted">Visitor text is untrusted. Check links before opening them.</p>
      <ul className="space-y-3">
        {(data?.data ?? []).map((s) => (
          <li key={s.id} className="rounded-lg border border-border bg-surface p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-medium">{s.node_name ?? s.node_id}</p>
                {s.suggested_url && <p className="break-all text-text-muted">{s.suggested_url}</p>}
                {s.note && <p className="whitespace-pre-wrap">{s.note}</p>}
                <p className="text-xs text-text-muted">{new Date(s.created_at).toLocaleString()}</p>
              </div>
              <select aria-label={`Status for ${s.node_name ?? s.node_id}`} value={s.status} onChange={(e) => setStatus(s.id, e.target.value)} className="rounded-lg border border-border bg-background px-2 py-1 text-sm">
                {STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
              </select>
            </div>
          </li>
        ))}
        {data && data.data.length === 0 && <li className="text-sm text-text-muted">No suggestions.</li>}
      </ul>
    </div>
  );
}

interface PageInfo {
  id: string;
  path: string;
  slug: string;
  title: string;
  status: 'draft' | 'published' | 'archived';
  visibility: 'public' | 'logged_in_only' | 'admin_only';
}

const VISIBILITY_LABEL: Record<PageInfo['visibility'], string> = {
  public: 'public',
  logged_in_only: 'signed-in members only',
  admin_only: 'admins only',
};

/** Where the module is mounted. The CMS page is the single switch for route, visibility and SEO. */
function PageBanner() {
  const { data, error } = useSWR<PageInfo | null>('/recommendations/admin/page-info', fetcher);
  if (data === undefined && !error) return null;
  if (!data) {
    return (
      <p role="status" className="mb-4 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-3 py-2 text-sm">
        No CMS page mounts the recommendations module, so visitors get a 404. Redeploy to run the seed, or ask the owner to restore it.
      </p>
    );
  }
  const live = data.status === 'published';
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
      <span className="text-text-muted">Public page:</span>
      {live ? (
        <a href={data.path} target="_blank" rel="noopener noreferrer" className="font-mono text-accent hover:underline">{data.path}</a>
      ) : (
        <span className="font-mono">{data.path}</span>
      )}
      <span className={`rounded-full px-2 py-0.5 text-xs ${live ? 'bg-green-500/10 text-green-600' : 'bg-yellow-500/10 text-yellow-600'}`}>{data.status}</span>
      <span className="text-xs text-text-muted">{VISIBILITY_LABEL[data.visibility]}</span>
      {!live && <span className="text-xs text-text-muted">(visitors get a 404 until it is published)</span>}
      <Link href={`/admin/pages/${data.id}/edit`} className="ml-auto text-accent hover:underline">
        Route, visibility &amp; SEO →
      </Link>
    </div>
  );
}

export function RecommendationsAdminClient() {
  const [tab, setTab] = useState<Tab>('datasets');
  const tabs: [Tab, string][] = [['datasets', 'Datasets'], ['callouts', 'Callouts'], ['suggestions', 'Suggestions']];
  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Recommendations</h1>
      <PageBanner />
      <div role="tablist" className="mb-6 flex gap-2 border-b border-border">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === id ? 'border-accent text-accent' : 'border-transparent text-text-muted hover:text-text'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'datasets' && <Datasets />}
      {tab === 'callouts' && <Callouts />}
      {tab === 'suggestions' && <Suggestions />}
    </div>
  );
}
