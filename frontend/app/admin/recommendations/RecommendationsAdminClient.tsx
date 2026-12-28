'use client';

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import adminApi from '@/lib/adminApi';
import { getErrorMessage } from '@/lib/api';
import { CALLOUT_DEFAULTS } from '@/lib/recommendations';
import { GraphHealth, Nodes, PlanPanel, SummaryLine, TableApplyBanner, type PlanSummary } from './GraphTools';

const fetcher = (url: string) => adminApi.get(url).then((r) => r.data);

type Tab = 'datasets' | 'nodes' | 'callouts' | 'suggestions' | 'health';

type BaseStatus = 'current' | 'stale_soft' | 'stale_hard' | 'unknown';

interface DatasetRow {
  id: string;
  wave: number;
  /** Human label (defaults to "wave N" from the number the uploader sent). The real wave is assigned at publish. */
  label?: string | null;
  status: 'draft' | 'published' | 'archived' | 'superseded';
  summary?: string | null;
  supersedes_id?: string | null;
  /** Restore lineage: set on a draft (or later the published row) that was created by restoring an archived dataset. */
  restores_dataset_id?: string | null;
  restores_revision?: number | null;
  base_revision?: number | null;
  /** The live graph revision when the list was fetched. */
  graph_revision?: number | null;
  base_status?: BaseStatus | null;
  published_revision?: number | null;
  generated_at: string;
  published_at: string | null;
  created_at: string;
  stats: { nodes: number; edges: number } | null;
  plan_summary?: PlanSummary | null;
  plan_blocking?: boolean | null;
  plan_confirmed?: boolean;
  import_report?: { error?: string | null; defaulted_decisions?: { code: string; slug: string; applied: string }[] } | null;
  diff_vs_published: {
    node_delta: number;
    edge_delta: number;
    nodes_added: number;
    nodes_removed: number;
    unreachable_node_ids?: string[];
    unreachable_count?: number;
    new_seed_ids?: string[];
    removed_seed_ids?: string[];
    warnings?: string[];
  } | null;
}

/** Prominent pre-publish warning: new seeds or nodes no seed can reach. */
function ReachabilityWarning({ diff }: { diff: NonNullable<DatasetRow['diff_vs_published']> }) {
  const newSeeds = diff.new_seed_ids ?? [];
  const unreachable = diff.unreachable_node_ids ?? [];
  const unreachableCount = diff.unreachable_count ?? unreachable.length;
  if (newSeeds.length === 0 && unreachableCount === 0) return null;
  const orphans = unreachableCount > 0;
  return (
    <div
      role="alert"
      className={`mt-2 rounded-lg border px-3 py-2 text-left text-xs ${orphans ? 'border-red-500/40 bg-red-500/10 text-red-700' : 'border-amber-500/40 bg-amber-500/10 text-amber-700'}`}
    >
      <p className="font-semibold">Check before publishing</p>
      {newSeeds.length > 0 && (
        <p>
          New seed{newSeeds.length === 1 ? '' : 's'} not in the live graph: <span className="font-mono">{newSeeds.join(', ')}</span>
        </p>
      )}
      {orphans && (
        <p>
          {unreachableCount} node{unreachableCount === 1 ? '' : 's'} not reachable from any seed: <span className="font-mono">{unreachable.join(', ')}</span>
        </p>
      )}
    </div>
  );
}

/** What a person calls this dataset: its label, never just a wave number (two datasets can both be "wave 9"). */
export const datasetName = (d: Pick<DatasetRow, 'label' | 'wave'>) => d.label?.trim() || `wave ${d.wave}`;
export const shortId = (id: string) => id.slice(0, 8);
const describeDataset = (d: DatasetRow) => `"${datasetName(d)}" (${shortId(d.id)})`;

function BaseChip({ d }: { d: DatasetRow }) {
  const live = d.graph_revision;
  if (d.base_revision === null || d.base_revision === undefined) {
    return <p className="text-xs text-text-muted">base unknown (uploaded without a base revision){live != null ? ` · live r${live}` : ''}</p>;
  }
  const tone = d.base_status === 'stale_hard' ? 'text-red-600' : d.base_status === 'stale_soft' ? 'text-amber-700' : 'text-text-muted';
  return (
    <p className={`text-xs ${tone}`}>
      base r{d.base_revision} → live r{live ?? '?'}
      {d.base_status === 'stale_hard' && ' · another dataset was published since: cannot be published'}
      {d.base_status === 'stale_soft' && ' · merges or identifier edits since: needs acknowledgement'}
    </p>
  );
}

/** Lineage lines: what a restore draft restores, and which drafts restored an archived dataset (visible in history). */
function LineageNote({ d, all }: { d: DatasetRow; all: DatasetRow[] }) {
  const source = d.restores_dataset_id ? all.find((x) => x.id === d.restores_dataset_id) : undefined;
  const restoredInto = all.filter((x) => x.restores_dataset_id === d.id);
  return (
    <>
      {d.restores_dataset_id && (
        <p className="text-xs text-text-muted" data-testid="lineage-source">
          Restores {source ? describeDataset(source) : <span className="font-mono">{shortId(d.restores_dataset_id)}</span>}
          {d.restores_revision != null ? ` · published at r${d.restores_revision}` : ''}
        </p>
      )}
      {restoredInto.length > 0 && (
        <p className="text-xs text-text-muted" data-testid="lineage-restored-into">
          Restored as {restoredInto.map((x) => `${describeDataset(x)} (${x.status})`).join(', ')}
        </p>
      )}
    </>
  );
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
const btn = 'rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50';
const primary = `${btn} bg-accent text-white hover:bg-accent/90`;
const secondary = `${btn} border border-border hover:border-accent hover:text-accent`;

function Datasets() {
  const { data, mutate } = useSWR<DatasetRow[]>('/recommendations/admin/datasets', fetcher);
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string; warnings?: string[] } | null>(null);
  const [planFor, setPlanFor] = useState<string | null>(null);
  const [showSuperseded, setShowSuperseded] = useState(false);
  const openDrafts = (data ?? []).filter((d) => d.status === 'draft');
  const supersededCount = (data ?? []).filter((d) => d.status === 'superseded').length;
  const rows = (data ?? []).filter((d) => showSuperseded || d.status !== 'superseded');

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
    if (!window.confirm(`Publish ${describeDataset(d)}? It replaces the live graph for all visitors. The server assigns its wave number.`)) return;
    return run(() => adminApi.post(`/recommendations/admin/datasets/${d.id}/publish`), 'Published.');
  };
  /**
   * Forward-only rollback: the archived dataset is never re-published or changed; a NEW draft is created from its content on
   * the current live graph and goes through the normal review. The dialog says what it does and what it cannot undo.
   */
  const restore = async (d: DatasetRow) => {
    if (!window.confirm(`Restore ${describeDataset(d)}?\n\nThis creates a NEW draft with that dataset's content, based on the current live graph. The archived dataset stays archived and nothing goes live until you review and publish the draft.\n\nMerges made since then are NOT undone.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await adminApi.post<{ id: string; deduplicated?: boolean; label?: string; warnings?: string[] }>(`/recommendations/admin/datasets/${d.id}/restore`);
      await mutate();
      setPlanFor(res.data.id);
      setMessage({ kind: 'ok', text: res.data.deduplicated ? 'A restore draft for this dataset already exists; opened its plan.' : 'Restore draft created. Review its plan below before publishing.', warnings: res.data.warnings ?? [] });
    } catch (e) {
      setMessage({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const remove = (d: DatasetRow) => {
    if (!window.confirm(`Delete the draft ${describeDataset(d)}?`)) return;
    return run(() => adminApi.delete(`/recommendations/admin/datasets/${d.id}`), 'Draft deleted.');
  };

  return (
    <div className="space-y-6">
      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-red-500' : 'text-green-600'}`}>
          {message.text}
        </p>
      )}
      {message?.warnings && message.warnings.length > 0 && (
        <ul role="status" aria-label="Restore warnings" className="list-disc space-y-0.5 pl-5 text-xs text-amber-700">
          {message.warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}
      {openDrafts.length > 1 && (
        <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
          <p className="font-semibold">{openDrafts.length} open drafts: possible twins</p>
          <p className="text-xs">Publish at most one. Older drafts built before another publish are blocked by the server; compare the labels, base revisions and sizes below, and delete the stale ones.</p>
        </div>
      )}
      {supersededCount > 0 && (
        <button type="button" className="text-xs underline" onClick={() => setShowSuperseded((v) => !v)}>
          {showSuperseded ? 'Hide' : 'Show'} {supersededCount} superseded draft{supersededCount === 1 ? '' : 's'}
        </button>
      )}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left">
            <tr><th className="p-2">Dataset</th><th className="p-2">Wave</th><th className="p-2">Status</th><th className="p-2">Size</th><th className="p-2">Change vs live</th><th className="p-2">Created</th><th className="p-2" /></tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id} className={`border-t border-border ${d.status === 'superseded' ? 'opacity-60' : ''}`}>
                <td className="p-2 text-left">
                  <p className="font-medium">{datasetName(d)} <span className="font-mono text-xs text-text-muted" title={d.id}>{shortId(d.id)}</span></p>
                  <LineageNote d={d} all={data ?? []} />
                  {d.status === 'draft' && <BaseChip d={d} />}
                  {d.status === 'published' && d.published_revision != null && <p className="text-xs text-text-muted">published at r{d.published_revision}</p>}
                  {d.status === 'superseded' && <p className="text-xs text-text-muted">replaced by a newer draft; kept for its rehearsal record</p>}
                  {d.summary && <p className="text-xs text-text-muted">{d.summary}</p>}
                </td>
                <td className="p-2" title={d.status === 'draft' ? 'A label until publish: the server assigns the real wave' : undefined}>{d.wave}</td>
                <td className="p-2 capitalize">{d.status}</td>
                <td className="p-2">{d.stats ? `${d.stats.nodes} nodes · ${d.stats.edges} edges` : '—'}</td>
                <td className="p-2">
                  {d.diff_vs_published
                    ? `${signed(d.diff_vs_published.node_delta)} nodes, ${signed(d.diff_vs_published.edge_delta)} edges (${d.diff_vs_published.nodes_added} added, ${d.diff_vs_published.nodes_removed} removed)`
                    : '—'}
                  {d.status === 'draft' && d.diff_vs_published && <ReachabilityWarning diff={d.diff_vs_published} />}
                  {d.status === 'draft' && d.plan_summary && (
                    <p className="mt-1 text-xs text-text-muted">
                      Graph apply: <SummaryLine s={d.plan_summary} />{d.plan_blocking ? ' · needs decisions' : d.plan_confirmed ? ' · confirmed' : ''}{' '}
                      <button type="button" className="underline" onClick={() => setPlanFor(planFor === d.id ? null : d.id)}>{planFor === d.id ? 'Hide plan' : 'Review plan'}</button>
                    </p>
                  )}
                  {d.status === 'draft' && planFor === d.id && <PlanPanel datasetId={d.id} onChanged={() => mutate()} />}
                  {d.status === 'published' && (d.import_report?.error || (d.import_report?.defaulted_decisions?.length ?? 0) > 0) && (
                    <TableApplyBanner status={d.import_report?.error ? 'failed' : 'applied_with_defaults'} defaulted={d.import_report?.defaulted_decisions ?? []} datasetId={d.id} onRetried={() => mutate()} />
                  )}
                </td>
                <td className="p-2">{new Date(d.created_at).toLocaleDateString()}</td>
                <td className="p-2 text-right space-x-2 whitespace-nowrap">
                  {d.status === 'archived' && (
                    <button type="button" className={secondary} disabled={busy} title="Create a new draft from this archived dataset" onClick={() => restore(d)}>Restore</button>
                  )}
                  {d.status === 'draft' && (
                    <>
                      <button type="button" className={primary} disabled={busy || d.base_status === 'stale_hard'} title={d.base_status === 'stale_hard' ? 'Another dataset was published after this draft was built. Submit a fresh snapshot.' : undefined} onClick={() => publish(d)}>Publish</button>
                      <button type="button" className={secondary} disabled={busy} onClick={() => remove(d)}>Delete</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {data && data.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-text-muted">No datasets yet.</td></tr>}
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

const INTRO_KEY = 'recommendations.suggestion_intro';

function SuggestionIntroEditor() {
  const { data, mutate } = useSWR<Record<string, string>>('/settings-public/recommendations', fetcher);
  const [edit, setEdit] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const current = edit ?? data?.[INTRO_KEY] ?? CALLOUT_DEFAULTS[INTRO_KEY];

  const save = async (text: string) => {
    setSaving(true);
    setMessage(null);
    try {
      await adminApi.patch('/settings/recommendations', { updates: { [INTRO_KEY]: text } });
      setEdit(null);
      await mutate();
      setMessage({ kind: 'ok', text: text.trim() ? 'Saved.' : 'Reset to the default text.' });
    } catch (e) {
      setMessage({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-2 rounded-lg border border-border bg-surface p-3">
      <label htmlFor="suggestion-intro" className="block text-sm font-medium">Suggestion dialog intro text</label>
      <p className="text-xs text-text-muted">Shown directly below the dialog title on the public page. Plain text only, up to 1000 characters. Clear it to use the default.</p>
      <textarea id="suggestion-intro" rows={4} maxLength={1000} value={current} onChange={(e) => setEdit(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm" />
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-red-500' : 'text-green-600'}`}>{message.text}</p>}
      <div className="flex gap-2">
        <button type="button" className={primary} disabled={saving} onClick={() => save(current)}>Save intro text</button>
        <button type="button" className={secondary} disabled={saving} onClick={() => save('')}>Reset to default</button>
      </div>
    </div>
  );
}

interface SuggestionRow {
  id: string;
  status: string;
  created_at: string;
  book_title: string | null;
  author_name: string | null;
  recommended_by: string | null;
  reference_url: string | null;
  matched_anchor_node_id: string | null;
  triage_reason: string | null;
  triaged_at: string | null;
  applied_in_wave: number | null;
  resulting_edge_id: string | null;
  // Legacy (pre-pipeline) rows
  node_id?: string | null;
  node_name?: string | null;
  suggested_url?: string | null;
  note?: string | null;
}

const STATUSES = ['pending', 'accepted', 'rejected', 'deferred'];

const safeHref = (u: string | null | undefined) => (u && /^https:\/\//i.test(u) ? u : null);

function Suggestions() {
  const [filter, setFilter] = useState('pending');
  const key = `/recommendations/admin/suggestions${filter && filter !== 'all' ? `?status=${filter}` : ''}`;
  const { data, mutate } = useSWR<{ data: SuggestionRow[]; total: number }>(key, fetcher);
  const [error, setError] = useState<string | null>(null);

  const setStatus = async (s: SuggestionRow, status: string) => {
    let triage_reason: string | undefined;
    if (status !== 'pending') {
      const input = window.prompt('Reason for the audit trail (optional, plain text, max 300 characters):', s.triage_reason ?? '');
      if (input === null) return;
      triage_reason = input.trim() || undefined;
    }
    setError(null);
    try {
      await adminApi.patch(`/recommendations/admin/suggestions/${s.id}`, triage_reason ? { status, triage_reason } : { status });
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
      <SuggestionIntroEditor />
      <div className="flex items-center gap-2">
        <select aria-label="Status filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm">
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          <option value="all">all</option>
        </select>
        <button type="button" className={secondary} onClick={exportCsv}>Export CSV</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      <p className="text-xs text-text-muted">Visitor text is untrusted. Check links before opening them.</p>
      <ul className="space-y-3">
        {(data?.data ?? []).map((s) => {
          const title = s.book_title ?? s.node_name ?? s.node_id ?? '(untitled)';
          const href = safeHref(s.reference_url ?? s.suggested_url);
          // Legacy rows (new/reviewed/applied/dismissed) keep rendering their own status.
          const options = STATUSES.includes(s.status) ? STATUSES : [...STATUSES, s.status];
          return (
            <li key={s.id} className="rounded-lg border border-border bg-surface p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium">
                    {title}
                    {s.author_name && <span className="font-normal text-text-muted"> by {s.author_name}</span>}
                  </p>
                  {s.recommended_by && (
                    <p>
                      <span className="text-text-muted">Recommended by </span>
                      {s.recommended_by}
                      {s.matched_anchor_node_id ? (
                        <span className="ml-2 rounded-full bg-green-500/10 px-2 py-0.5 text-xs text-green-600" title={s.matched_anchor_node_id}>anchor: {s.matched_anchor_node_id}</span>
                      ) : (
                        <span className="ml-2 rounded-full bg-yellow-500/10 px-2 py-0.5 text-xs text-yellow-600">no anchor match</span>
                      )}
                    </p>
                  )}
                  {href ? (
                    <p className="break-all"><a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-accent hover:underline">{href}</a></p>
                  ) : (
                    (s.reference_url ?? s.suggested_url) && <p className="break-all text-text-muted">{s.reference_url ?? s.suggested_url}</p>
                  )}
                  {s.note && <p className="whitespace-pre-wrap">{s.note}</p>}
                  {s.triage_reason && <p><span className="text-text-muted">Reason: </span>{s.triage_reason}</p>}
                  {(s.triaged_at || s.applied_in_wave != null || s.resulting_edge_id) && (
                    <p className="text-xs text-text-muted">
                      {s.triaged_at && <>Triaged {new Date(s.triaged_at).toLocaleString()}</>}
                      {s.applied_in_wave != null && <> · wave {s.applied_in_wave}</>}
                      {s.resulting_edge_id && <> · edge <span className="font-mono">{s.resulting_edge_id}</span></>}
                    </p>
                  )}
                  <p className="text-xs text-text-muted">{new Date(s.created_at).toLocaleString()}</p>
                </div>
                <select aria-label={`Status for ${title}`} value={s.status} onChange={(e) => setStatus(s, e.target.value)} className="rounded-lg border border-border bg-background px-2 py-1 text-sm">
                  {options.map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
              </div>
            </li>
          );
        })}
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
  const tabs: [Tab, string][] = [['datasets', 'Datasets'], ['nodes', 'Nodes'], ['callouts', 'Callouts'], ['suggestions', 'Suggestions'], ['health', 'Graph health']];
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
      {tab === 'nodes' && <Nodes />}
      {tab === 'health' && <GraphHealth />}
      {tab === 'callouts' && <Callouts />}
      {tab === 'suggestions' && <Suggestions />}
    </div>
  );
}
