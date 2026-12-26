'use client';

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import adminApi from '@/lib/adminApi';
import { getErrorMessage } from '@/lib/api';
import type { SingAlongSongMeta } from '@/components/sing-along/types';

const fetcher = (url: string) => adminApi.get(url).then((r) => r.data);

const btn = 'rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50';
const primary = `${btn} bg-accent text-white hover:bg-accent/90`;
const secondary = `${btn} border border-border hover:border-accent hover:text-accent`;
const input = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm';

interface PageInfo {
  id: string;
  path: string;
  status: string;
  visibility: 'public' | 'logged_in_only' | 'admin_only';
}

const VISIBILITY_LABEL: Record<PageInfo['visibility'], string> = {
  public: 'public',
  logged_in_only: 'signed-in members only',
  admin_only: 'admins only',
};

/** Where the module is mounted. The CMS page is the single switch for route, visibility and SEO. */
function PageBanner() {
  const { data, error } = useSWR<PageInfo | null>('/admin/sing-along/page-info', fetcher);
  if (data === undefined && !error) return null;
  if (!data) {
    return (
      <p role="status" className="mb-4 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-3 py-2 text-sm">
        No CMS page mounts the sing-along module, so visitors get a 404. Redeploy to run the seed, or ask the owner to restore it.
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

interface Draft {
  title: string;
  subtitle: string;
  attribution: string;
  display_order: string;
  tags: string;
}

function EditForm({ song, busy, onSave, onCancel }: { song: SingAlongSongMeta; busy: boolean; onSave: (body: Record<string, unknown>) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<Draft>({
    title: song.title,
    subtitle: song.subtitle ?? '',
    attribution: song.attribution ?? '',
    display_order: String(song.display_order),
    tags: song.tags.map((t) => t.name).join(', '),
  });
  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft({ ...draft, [k]: e.target.value });
  const order = Number(draft.display_order);
  const valid = draft.title.trim().length > 0 && Number.isInteger(order);

  return (
    <form
      aria-label={`Edit ${song.title}`}
      className="grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onSave({
          title: draft.title.trim(),
          subtitle: draft.subtitle.trim() || null,
          attribution: draft.attribution.trim() || null,
          display_order: order,
          tags: draft.tags.split(',').map((t) => t.trim()).filter(Boolean),
        });
      }}
    >
      <label className="text-sm">
        <span className="mb-1 block text-text-muted">Title</span>
        <input className={input} value={draft.title} onChange={set('title')} required />
      </label>
      <label className="text-sm">
        <span className="mb-1 block text-text-muted">Subtitle</span>
        <input className={input} value={draft.subtitle} onChange={set('subtitle')} />
      </label>
      <label className="text-sm">
        <span className="mb-1 block text-text-muted">Display order</span>
        <input className={input} type="number" value={draft.display_order} onChange={set('display_order')} />
      </label>
      <label className="text-sm">
        <span className="mb-1 block text-text-muted">Tags (comma separated)</span>
        <input className={input} value={draft.tags} onChange={set('tags')} />
      </label>
      <label className="text-sm sm:col-span-2">
        <span className="mb-1 block text-text-muted">Attribution</span>
        <textarea className={input} rows={3} value={draft.attribution} onChange={set('attribution')} />
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className={primary} disabled={busy || !valid}>Save</button>
        <button type="button" className={secondary} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export function SingAlongAdminClient() {
  const { data, error, mutate } = useSWR<{ songs: SingAlongSongMeta[] }>('/admin/sing-along/songs', fetcher);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage({ kind: 'ok', text: ok });
      await mutate();
      return true;
    } catch (e) {
      setMessage({ kind: 'error', text: getErrorMessage(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const toggle = (s: SingAlongSongMeta) => {
    const next = s.status === 'published' ? 'draft' : 'published';
    if (next === 'published' && !window.confirm(`Publish "${s.title}"? Visitors will see it on the Sing-Along page.`)) return;
    return run(() => adminApi.patch(`/admin/sing-along/songs/${s.id}/status`, { status: next }), next === 'published' ? `Published "${s.title}".` : `Unpublished "${s.title}" (now a draft).`);
  };

  const remove = (s: SingAlongSongMeta) => {
    if (!window.confirm(`Delete "${s.title}"? It disappears from the site and the admin list.`)) return;
    return run(() => adminApi.delete(`/admin/sing-along/songs/${s.id}`), `Deleted "${s.title}".`);
  };

  const save = async (s: SingAlongSongMeta, body: Record<string, unknown>) => {
    if (await run(() => adminApi.patch(`/admin/sing-along/songs/${s.id}`, body), `Saved "${s.title}".`)) setEditing(null);
  };

  const songs = data?.songs ?? [];

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Sing-Along</h1>
      <PageBanner />
      <p className="mb-4 text-sm text-text-muted">
        Songs submitted by the Backstage MCP agent arrive here as drafts. Review them, then publish.
      </p>
      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`mb-3 text-sm ${message.kind === 'error' ? 'text-red-500' : 'text-green-600'}`}>
          {message.text}
        </p>
      )}
      {error && <p role="alert" className="mb-3 text-sm text-red-500">{getErrorMessage(error)}</p>}

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left">
            <tr>
              <th className="p-2">Order</th>
              <th className="p-2">Song</th>
              <th className="p-2">Status</th>
              <th className="p-2">Tags</th>
              <th className="p-2">BPM</th>
              <th className="p-2">Key / meter</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {songs.map((s) => (
              <tr key={s.id} className="border-t border-border align-top">
                <td className="p-2">{s.display_order}</td>
                <td className="p-2">
                  <div className="font-medium">{s.title}</div>
                  {s.subtitle && <div className="text-xs italic text-text-muted">{s.subtitle}</div>}
                  <div className="font-mono text-xs text-text-muted">{s.slug}</div>
                </td>
                <td className="p-2">
                  <span className={`rounded-full px-2 py-0.5 text-xs ${s.status === 'published' ? 'bg-green-500/10 text-green-600' : 'bg-yellow-500/10 text-yellow-600'}`}>{s.status}</span>
                </td>
                <td className="p-2">
                  <div className="flex flex-wrap gap-1">
                    {s.tags.map((t) => (
                      <span key={t.id} className="rounded-full border border-border px-2 py-0.5 text-xs">{t.name}</span>
                    ))}
                    {s.tags.length === 0 && <span className="text-text-muted">—</span>}
                  </div>
                </td>
                <td className="p-2">{s.default_bpm}</td>
                <td className="p-2">{[s.key_signature, s.time_signature].filter(Boolean).join(' · ') || '—'}</td>
                <td className="space-x-2 whitespace-nowrap p-2 text-right">
                  <button type="button" className={s.status === 'published' ? secondary : primary} disabled={busy} onClick={() => toggle(s)}>
                    {s.status === 'published' ? 'Unpublish' : 'Publish'}
                  </button>
                  <button type="button" className={secondary} disabled={busy} onClick={() => setEditing(editing === s.id ? null : s.id)}>Edit</button>
                  <button type="button" className={secondary} disabled={busy} onClick={() => remove(s)}>Delete</button>
                </td>
              </tr>
            ))}
            {data && songs.length === 0 && (
              <tr><td colSpan={7} className="p-4 text-center text-text-muted">No songs yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {songs.filter((s) => s.id === editing).map((s) => (
        <div key={s.id} className="mt-4">
          <EditForm song={s} busy={busy} onSave={(body) => save(s, body)} onCancel={() => setEditing(null)} />
        </div>
      ))}
    </div>
  );
}
