'use client';

import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import adminApi from '@/lib/adminApi';
import { getErrorMessage } from '@/lib/api';

const fetcher = (url: string) => adminApi.get(url).then((r) => r.data);
const btn = 'rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50';
const primary = `${btn} bg-accent text-white hover:bg-accent/90`;
const secondary = `${btn} border border-border hover:border-accent hover:text-accent`;

type Msg = { kind: 'ok' | 'error'; text: string } | null;
const Message = ({ m }: { m: Msg }) =>
  m ? (
    <p role={m.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${m.kind === 'error' ? 'text-red-500' : 'text-green-600'}`}>{m.text}</p>
  ) : null;

export interface PlanSummary {
  created: number; updated: number; renamed: number; reactivated: number; archived: number; merged: number;
  edges_added: number; edges_updated: number; edges_retired: number; identifiers_added: number; shortlist_changed: number;
}
interface BlockingItem { code: string; slug?: string; readers?: number; options?: string[]; [k: string]: unknown }
interface ApplyPlan { blocking: boolean; blocking_items: BlockingItem[]; warnings: { code: string; slug?: string; message: string }[]; summary: PlanSummary }
interface StoredPlan {
  version: 1;
  nodes: Record<string, { action?: string; uid?: string; merge_into?: string; slug_collision?: string; rename_to?: string; skip_identifiers?: string[] }>;
  ack: { merges: string[]; mass_archive: boolean; reclaim_merged_alias: string[]; stale_base: boolean };
  /** Server-set audit fields; null/absent until the operator has saved decisions. */
  saved_at?: string | null;
  saved_by?: string | null;
}
/** GET /plan and POST /resolve: resolve omits dataset_id. */
interface PlanResponse {
  dataset_id?: string;
  import_plan: StoredPlan;
  apply_plan: ApplyPlan;
  /** GET /plan only, drafts only: where the draft's base stands against the live graph. */
  base?: { base_revision: number | null; graph_revision: number; last_publish_revision: number; base_status: 'current' | 'stale_soft' | 'stale_hard' | 'unknown' } | null;
}

const emptyPlan = (): StoredPlan => ({ version: 1, nodes: {}, ack: { merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false } });
const hydratePlan = (p: StoredPlan | null | undefined): StoredPlan => ({
  version: 1,
  nodes: p?.nodes ?? {},
  ack: { merges: p?.ack?.merges ?? [], mass_archive: p?.ack?.mass_archive ?? false, reclaim_merged_alias: p?.ack?.reclaim_merged_alias ?? [], stale_base: p?.ack?.stale_base ?? false },
});

const SUMMARY_LABELS: [keyof PlanSummary, string][] = [
  ['created', 'new nodes'], ['updated', 'updated'], ['renamed', 'renamed'], ['reactivated', 'reactivated'], ['archived', 'archived'],
  ['merged', 'merged'], ['edges_added', 'edges added'], ['edges_retired', 'edges retired'],
];

export function SummaryLine({ s }: { s: Partial<PlanSummary> | null | undefined }) {
  const parts = SUMMARY_LABELS.filter(([k]) => (s?.[k] ?? 0) > 0).map(([k, l]) => `${s?.[k]} ${l}`);
  return <span>{parts.length ? parts.join(' · ') : 'no changes'}</span>;
}

const BLOCK_HELP: Record<string, string> = {
  slug_collision: 'This slug belongs to a retired node. Choose what the dataset entry means.',
  identifier_conflict: 'A strong identifier (ISBN, ASIN, …) already belongs to another node.',
  uid_mismatch: 'The uid in the dataset does not match the node found by slug.',
  mass_archive: 'Nodes missing from this snapshot will be archived (hidden from the live graph, kept in the database).',
  kind_change_with_readers: 'A node changes kind while readers have it saved.',
  merge_unacknowledged: 'A merge needs your acknowledgement. Merging cannot be undone.',
};

/** Explicit, counted confirmation that nodes absent from the snapshot get archived. Required for even one node. */
function ArchiveConfirm({ item, checked, onChange }: { item: BlockingItem; checked: boolean; onChange: (v: boolean) => void }) {
  const n = Number(item.archive_count ?? 0);
  const threshold = Number(item.threshold ?? 0);
  const sample = Array.isArray(item.sample) ? (item.sample as string[]) : [];
  const large = item.large === true;
  return (
    <div className="space-y-1">
      {large && (
        <p role="alert" className="font-semibold text-red-700">
          Large share of the graph: {n} nodes would be archived (the usual limit is {threshold}). This is often a partial or filtered snapshot. Check the file before confirming.
        </p>
      )}
      {sample.length > 0 && (
        <p>
          Would be archived: <span className="font-mono">{sample.join(', ')}{n > sample.length ? `, … and ${n - sample.length} more` : ''}</span>
        </p>
      )}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        I confirm that {n} node{n === 1 ? '' : 's'} will be archived{large ? ' (a large share of the graph)' : ''}
      </label>
    </div>
  );
}

/** Decisions for one draft: shows the dry-run plan, saves operator decisions, rehearses. Nothing here publishes. */
export function PlanPanel({ datasetId, onChanged }: { datasetId: string; onChanged: () => void }) {
  const { data, mutate } = useSWR<PlanResponse>(`/recommendations/admin/datasets/${datasetId}/plan`, fetcher);
  const [plan, setPlan] = useState<StoredPlan>(emptyPlan);
  const [confirmed, setConfirmed] = useState(false);
  const hydrated = useRef(false);
  // Seed local decisions from what the server already has, once. Later revalidations must not clobber in-progress edits.
  useEffect(() => {
    if (!data || hydrated.current) return;
    hydrated.current = true;
    // Decisions carried over from a superseded draft are stored unconfirmed (no saved_at): show them, but the owner
    // must still confirm again (Rehearse stays disabled). Acknowledgements are never carried, so they stay unchecked.
    if (data.import_plan) {
      const hydrated = hydratePlan(data.import_plan);
      if (data.import_plan.saved_at) {
        setPlan(hydrated);
        setConfirmed(true);
      } else {
        setPlan({ ...hydrated, ack: { ...hydrated.ack, mass_archive: false, stale_base: false } });
      }
      if (!data.import_plan.saved_at && Object.keys(data.import_plan.nodes ?? {}).length > 0) setCarried(true);
    }
  }, [data]);
  const [carried, setCarried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [rehearsal, setRehearsal] = useState<{ counts: Partial<PlanSummary>; roundtrip_equal: boolean } | null>(null);

  const setNode = (slug: string, patch: Record<string, unknown>) =>
    setPlan((p) => ({ ...p, nodes: { ...p.nodes, [slug]: { ...p.nodes[slug], ...patch } } }));

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const { saved_at: _a, saved_by: _b, ...body } = plan;
      const res = await adminApi.post<PlanResponse>(`/recommendations/admin/datasets/${datasetId}/resolve`, { import_plan: body });
      await mutate({ dataset_id: datasetId, import_plan: res.data.import_plan, apply_plan: res.data.apply_plan, base: res.data.base ?? data?.base ?? null }, { revalidate: false });
      setCarried(false);
      setConfirmed(true);
      setMsg({ kind: 'ok', text: res.data.apply_plan.blocking ? 'Decisions saved. Some items still need a decision.' : 'Plan confirmed.' });
      onChanged();
    } catch (e) {
      setMsg({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const rehearse = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await adminApi.post(`/recommendations/admin/datasets/${datasetId}/rehearse`);
      setRehearsal(res.data.rehearsal ?? null);
      setMsg({ kind: 'ok', text: 'Rehearsal finished. Nothing was published or changed.' });
      onChanged();
    } catch (e) {
      setMsg({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <p className="text-xs text-text-muted">Loading plan…</p>;
  if (!data.apply_plan) return <p role="alert" className="text-xs text-red-500">The plan response was not in the expected shape.</p>;
  const { summary, warnings = [], blocking_items: blockingItems = [] } = data.apply_plan;

  return (
    <div className="mt-2 space-y-3 rounded-lg border border-border bg-surface p-3 text-left text-xs" aria-label="Apply plan">
      <p className="font-semibold">Apply plan: <SummaryLine s={summary} /></p>
      {carried && !confirmed && (
        <p className="text-amber-700">Decisions carried over from the superseded draft; review and confirm again.</p>
      )}
      {warnings.map((w, i) => (
        <p key={i} className="text-amber-700">{w.message}</p>
      ))}
      {data.base?.base_status === 'stale_hard' && (
        <div role="alert" className="rounded border border-red-500/40 bg-red-500/10 p-2">
          <p className="font-semibold">Stale base: this draft cannot be published</p>
          <p>Another dataset was published after this draft was built (draft base r{data.base.base_revision}, last publish r{data.base.last_publish_revision}). Publishing it would silently revert that work. Ask for a fresh snapshot built on the live graph; no acknowledgement overrides this.</p>
        </div>
      )}
      {data.base?.base_status === 'stale_soft' && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 space-y-1">
          <p className="font-semibold">The graph changed since this draft&apos;s base</p>
          <p>Merges or identifier edits happened after r{data.base.base_revision} (live is now r{data.base.graph_revision}). No other dataset was published, and the planner keeps those edits, but check the plan below.</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={plan.ack.stale_base} onChange={(e) => setPlan((p) => ({ ...p, ack: { ...p.ack, stale_base: e.target.checked } }))} />
            I have reviewed the changes since r{data.base.base_revision} and want to publish anyway
          </label>
        </div>
      )}
      {data.base?.base_status === 'unknown' && (
        <p className="text-text-muted">This draft was uploaded without a base revision, so it cannot be checked against later changes.</p>
      )}
      {blockingItems.map((b, i) => (
        <div key={`${b.code}-${b.slug ?? i}`} className="rounded border border-red-500/40 bg-red-500/10 p-2 space-y-1">
          <p className="font-semibold">{b.code.replace(/_/g, ' ')}{b.slug ? <span className="font-mono"> · {b.slug}</span> : null}</p>
          <p>{BLOCK_HELP[b.code] ?? 'Needs a decision.'}{typeof b.readers === 'number' ? ` ${b.readers} reader(s) affected.` : ''}</p>
          {b.code === 'slug_collision' && b.slug && (
            <select
              aria-label={`Decision for ${b.slug}`}
              value={plan.nodes[b.slug]?.slug_collision ?? ''}
              onChange={(e) => setNode(b.slug!, { slug_collision: e.target.value || undefined })}
              className="rounded border border-border bg-background p-1"
            >
              <option value="">Choose…</option>
              {(b.options ?? ['reactivate', 'new_work_reclaim_slug', 'new_work_rename']).map((o) => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}
            </select>
          )}
          {b.code === 'slug_collision' && b.slug && plan.nodes[b.slug]?.slug_collision === 'new_work_rename' && (
            <input aria-label={`New slug for ${b.slug}`} value={plan.nodes[b.slug]?.rename_to ?? ''} onChange={(e) => setNode(b.slug!, { rename_to: e.target.value })} className="ml-2 rounded border border-border bg-background p-1 font-mono" placeholder="new-slug" />
          )}
          {b.code === 'mass_archive' && (
            <ArchiveConfirm item={b} checked={plan.ack.mass_archive} onChange={(v) => setPlan((p) => ({ ...p, ack: { ...p.ack, mass_archive: v } }))} />
          )}
          {b.code === 'merge_unacknowledged' && b.slug && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={plan.ack.merges.includes(b.slug)} onChange={(e) => setPlan((p) => ({ ...p, ack: { ...p.ack, merges: e.target.checked ? [...p.ack.merges, b.slug!] : p.ack.merges.filter((x) => x !== b.slug) } }))} />
              I understand merging cannot be undone
            </label>
          )}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={secondary} disabled={busy} onClick={save}>{blockingItems.length ? 'Save decisions' : 'Confirm plan'}</button>
        <button type="button" className={secondary} disabled={busy || !confirmed} onClick={rehearse}>Rehearse</button>
        <span className="text-text-muted">Rehearse runs the real apply and rolls it back. Nothing is published or changed.</span>
      </div>
      {rehearsal && (
        <p role="status">
          Rehearsal: <SummaryLine s={rehearsal.counts} /> · public payload round-trip {rehearsal.roundtrip_equal ? 'matches' : 'DIFFERS'}
        </p>
      )}
      <Message m={msg} />
    </div>
  );
}

/** Banner shown on the published row when the table apply did not finish cleanly. */
export function TableApplyBanner({ status, defaulted, datasetId, onRetried }: { status: string; defaulted: { code: string; slug: string; applied: string }[]; datasetId: string; onRetried: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  if (status === 'ok') return null;
  const retry = async () => {
    setBusy(true);
    try {
      const res = await adminApi.post(`/recommendations/admin/datasets/${datasetId}/reapply`);
      if (res.data?.table_apply === 'failed') setMsg({ kind: 'error', text: `Retry failed: ${res.data.import_report?.error ?? 'unknown error'}` });
      else if (res.data?.table_apply === 'applied_with_defaults') setMsg({ kind: 'ok', text: 'Re-applied, but some decisions were defaulted.' });
      onRetried();
    } catch (e) {
      setMsg({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="alert" className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-left text-xs text-amber-700">
      <p className="font-semibold">{status === 'failed' ? 'The graph tables did not update.' : 'Applied with default decisions.'} The public page is not affected.</p>
      {defaulted.map((d, i) => <p key={i} className="font-mono">{d.code} · {d.slug} → {d.applied}</p>)}
      <button type="button" className={`${secondary} mt-1`} disabled={busy} onClick={retry}>Retry</button>
      <Message m={msg} />
    </div>
  );
}

interface NodeRow { id: string; slug: string; kind: string; name: string; author_name?: string | null; status: string; reader_count: number }
interface NodeDetail extends NodeRow { identifiers: { id: string; kind: string; value_raw?: string | null; value_norm: string }[]; slug_aliases: { slug: string }[] }

function NodeDetailPane({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, mutate } = useSWR<NodeDetail>(`/recommendations/admin/nodes/${id}`, fetcher);
  const [kind, setKind] = useState('isbn13');
  const [value, setValue] = useState('');
  const [loser, setLoser] = useState('');
  const [ack, setAck] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ kind: 'ok', text: ok });
      await mutate();
    } catch (e) {
      setMsg({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  if (!data) return <p className="text-sm text-text-muted">Loading…</p>;
  return (
    <div className="space-y-3 rounded-lg border border-border p-3 text-sm" aria-label="Node detail">
      <div className="flex justify-between">
        <p className="font-semibold">{data.name} <span className="font-mono text-xs text-text-muted">{data.slug}</span></p>
        <button type="button" className={secondary} onClick={onClose}>Close</button>
      </div>
      <p className="text-xs text-text-muted">{data.kind} · {data.status} · {data.reader_count} reader(s) · id <span className="font-mono">{data.id}</span></p>
      {data.slug_aliases.length > 0 && <p className="text-xs">Old slugs: <span className="font-mono">{data.slug_aliases.map((a) => a.slug).join(', ')}</span></p>}
      <div>
        <p className="font-semibold">Identifiers</p>
        <ul className="text-xs">
          {data.identifiers.map((i) => (
            <li key={i.id} className="flex items-center gap-2">
              <span className="font-mono">{i.kind}: {i.value_raw ?? i.value_norm}</span>
              <button type="button" className="text-red-500 underline" disabled={busy} onClick={() => act(() => adminApi.delete(`/recommendations/admin/nodes/${id}/identifiers/${i.id}`), 'Identifier removed.')}>Delete</button>
            </li>
          ))}
          {data.identifiers.length === 0 && <li className="text-text-muted">None.</li>}
        </ul>
        <div className="mt-1 flex gap-2">
          <select aria-label="Identifier kind" value={kind} onChange={(e) => setKind(e.target.value)} className="rounded border border-border bg-background p-1 text-xs">
            {['isbn13', 'isbn10', 'asin', 'openlibrary', 'goodreads', 'url'].map((k) => <option key={k}>{k}</option>)}
          </select>
          <input aria-label="Identifier value" value={value} onChange={(e) => setValue(e.target.value)} className="flex-1 rounded border border-border bg-background p-1 text-xs" />
          <button type="button" className={secondary} disabled={busy || !value.trim()} onClick={() => act(async () => { await adminApi.put(`/recommendations/admin/nodes/${id}/identifiers`, { kind, value }); setValue(''); }, 'Identifier added.')}>Add</button>
        </div>
      </div>
      {data.status === 'active' && (
        <div className="space-y-1 border-t border-border pt-2">
          <p className="font-semibold">Merge a duplicate into this node</p>
          <p className="text-xs text-red-600">Merging cannot be undone in this version. Readers&apos; saved items on the merged node move to this one.</p>
          <input aria-label="Duplicate node id" value={loser} onChange={(e) => setLoser(e.target.value)} placeholder="Node id of the duplicate" className="w-full rounded border border-border bg-background p-1 font-mono text-xs" />
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I understand this cannot be undone</label>
          <button type="button" className={secondary} disabled={busy || !ack || !loser.trim()} onClick={() => act(async () => { await adminApi.post(`/recommendations/admin/nodes/${id}/merge`, { loser_id: loser.trim(), acknowledge: true }); setLoser(''); setAck(false); }, 'Merged.')}>Merge</button>
        </div>
      )}
      <Message m={msg} />
    </div>
  );
}

export function Nodes() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [open, setOpen] = useState<string | null>(null);
  const qs = new URLSearchParams({ status, ...(q.trim() ? { q: q.trim() } : {}) }).toString();
  const { data } = useSWR<{ data: NodeRow[]; total: number }>(`/recommendations/admin/nodes?${qs}`, fetcher);
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <input aria-label="Search nodes" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or slug" className="flex-1 rounded-lg border border-border bg-background p-2 text-sm" />
        <select aria-label="Node status" value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border border-border bg-background p-2 text-sm">
          <option value="active">Active</option><option value="archived">Archived</option><option value="merged">Merged</option>
        </select>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left"><tr><th className="p-2">Name</th><th className="p-2">Kind</th><th className="p-2">Slug</th><th className="p-2">Readers</th><th className="p-2" /></tr></thead>
          <tbody>
            {(data?.data ?? []).map((n) => (
              <tr key={n.id} className="border-t border-border">
                <td className="p-2">{n.name}</td><td className="p-2">{n.kind}</td><td className="p-2 font-mono text-xs">{n.slug}</td><td className="p-2">{n.reader_count}</td>
                <td className="p-2 text-right"><button type="button" className={secondary} onClick={() => setOpen(n.id)}>Open</button></td>
              </tr>
            ))}
            {data && data.data.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-text-muted">No nodes.</td></tr>}
          </tbody>
        </table>
      </div>
      {open && <NodeDetailPane id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface Verify { ok: boolean; error?: string; counts: Record<string, number>; blocking_items?: number; defaulted_decisions?: number; second_apply_changes?: number; mode?: 'dataset_parity' | 'tables_integrity'; graph_revision?: number; changes_since_publish?: number; payload_comparison_informational?: boolean; read_model_matches_tables?: boolean; rehearsal: { recorded: boolean; kind: string | null; at: string | null } }

export function GraphHealth() {
  const { data: flags, mutate: mutateFlags } = useSWR<{ graph_source: 'dataset' | 'tables'; reading_list?: 'off' | 'owner' | 'on' }>('/recommendations/admin/flags', fetcher);
  const [verify, setVerify] = useState<Verify | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ kind: 'error', text: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const doVerify = () => act(async () => setVerify((await adminApi.get('/recommendations/admin/graph/verify')).data));
  const backfill = () =>
    act(async () => {
      const r = (await adminApi.post('/recommendations/admin/graph/backfill?apply=true')).data;
      const rep = r.import_report as { counts?: Partial<PlanSummary>; defaulted_decisions?: unknown[] } | undefined;
      const defaulted = rep?.defaulted_decisions?.length ?? 0;
      setMsg({ kind: 'ok', text: `Backfill finished: ${rep?.counts ? SUMMARY_LABELS.filter(([k]) => (rep.counts?.[k] ?? 0) > 0).map(([k, l]) => `${rep.counts![k]} ${l}`).join(' · ') || 'no changes' : 'done'}${defaulted ? ` · ${defaulted} defaulted decision(s)` : ''}.` });
    });
  const setSource = (graph_source: 'dataset' | 'tables') =>
    act(async () => {
      await adminApi.put('/recommendations/admin/flags', { graph_source });
      await mutateFlags();
      setMsg({ kind: 'ok', text: `Graph source set to ${graph_source}. It can take a minute to apply.` });
    });
  const setReadingList = (reading_list: 'off' | 'owner' | 'on') =>
    act(async () => {
      await adminApi.put('/recommendations/admin/flags', { reading_list });
      await mutateFlags();
      setMsg({ kind: 'ok', text: `Reading list set to ${reading_list}. It can take a minute to apply.` });
    });
  const readingList = flags?.reading_list ?? 'off';
  return (
    <div className="space-y-4">
      <h2 className="font-semibold">Graph health</h2>
      <p className="text-sm text-text-muted">The public page still reads from the published dataset until you switch the source to tables. Switching needs a clean verify and a recorded rehearsal.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={busy} onClick={doVerify}>Verify</button>
        <button type="button" className={secondary} disabled={busy} onClick={backfill}>Backfill from published</button>
        <a className={secondary} href="#" onClick={(e) => { e.preventDefault(); act(async () => { const r = (await adminApi.get('/recommendations/admin/graph/export')).data; const url = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'recommendations-graph.json'; a.click(); URL.revokeObjectURL(url); }); }}>Export graph</a>
      </div>
      {verify && (
        <div role="status" className="rounded-lg border border-border p-3 text-sm">
          <p className="font-semibold">{verify.ok ? 'Verify: all checks pass' : `Verify: not ready${verify.error ? ` (${verify.error})` : ''}`}</p>
          <p className="text-xs">{verify.counts.nodes_active} active nodes · {verify.counts.edges_active} active edges · {verify.counts.seeds} seeds</p>
          <p className="text-xs">Blocking items: {verify.blocking_items ?? 0} · Defaulted decisions: {verify.defaulted_decisions ?? 0}</p>
          {verify.mode === 'tables_integrity' && (
            <p className="text-xs">
              Live graph r{verify.graph_revision ?? '?'} · {verify.changes_since_publish ?? 0} change{verify.changes_since_publish === 1 ? '' : 's'} (merges, identifier edits) since the last publish. Comparison with the published file is informational: the tables are the live truth. Public read model {verify.read_model_matches_tables ? 'matches' : 'DOES NOT MATCH'} the tables.
            </p>
          )}
          <p className="text-xs">Rehearsal: {verify.rehearsal.recorded ? `recorded (${verify.rehearsal.kind}) ${verify.rehearsal.at ?? ''}` : 'none recorded since the last backfill'}</p>
        </div>
      )}
      <div className="space-y-1">
        <p className="text-sm">Graph source: <strong>{flags?.graph_source ?? '…'}</strong></p>
        <div className="flex gap-2">
          <button type="button" className={secondary} disabled={busy || flags?.graph_source === 'tables'} onClick={() => setSource('tables')}>Switch to tables</button>
          <button type="button" className={secondary} disabled={busy || flags?.graph_source === 'dataset'} onClick={() => setSource('dataset')}>Switch back to dataset</button>
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-sm">Reading list: <strong>{flags ? readingList : '…'}</strong></p>
        <p className="text-xs text-text-muted">Off hides every reading-list control. Owner shows it to the Owner account only. On shows it to every signed-in member.</p>
        <div className="flex gap-2">
          {(['off', 'owner', 'on'] as const).map((m) => (
            <button key={m} type="button" className={secondary} disabled={busy || !flags || readingList === m} onClick={() => setReadingList(m)}>
              {m === 'off' ? 'Turn off' : m === 'owner' ? 'Owner only' : 'Turn on'}
            </button>
          ))}
        </div>
      </div>
      <Message m={msg} />
    </div>
  );
}
