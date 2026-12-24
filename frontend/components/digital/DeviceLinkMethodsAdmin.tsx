'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { AlertTriangle, CheckCircle, Circle } from 'lucide-react';
import adminApi from '@/lib/adminApi';
import { adminFetcher } from '@/lib/swr';

export interface MethodRow {
  readerId: string;
  label: string;
  verified: boolean;
  verifiedAt: string | null;
  resetAt: string | null;
  yes: number;
  no: number;
  noLast30Days: number;
  pending: number;
}
interface Overview {
  methods: MethodRow[];
  history: { readerId: string; answer: 'yes' | 'no'; via: 'in_app' | 'email'; answeredAt: string }[];
}

const OVERVIEW_URL = '/digital-products/device-link-methods/admin';
const NEW_FOR_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * FR-021 (staff, `digital.deliver`): which device-link routes members have confirmed working,
 * the yes/no history, and a reset to un-verify a method confirmed by mistake. Members' "no"
 * answers are flagged here; every verify / "no" / reset is also in the audit log.
 */
export function DeviceLinkMethodsAdmin() {
  const { data, mutate } = useSWR<Overview>(OVERVIEW_URL, adminFetcher);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  if (!data) return null;
  const labelOf = (id: string) => data.methods.find((m) => m.readerId === id)?.label ?? id;

  const reset = async (m: MethodRow) => {
    if (!window.confirm(`Un-verify the device link for ${m.label}? The “untested” note will return for everyone.`)) {
      return;
    }
    setBusy(m.readerId);
    setError('');
    try {
      await adminApi.post(`/digital-products/device-link-methods/${encodeURIComponent(m.readerId)}/reset`);
      await mutate();
    } catch {
      setError('Could not reset this method. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-lg border border-border p-4 space-y-3" aria-label="Device link verification">
      <div>
        <h3 className="font-semibold text-sm">Device-link verification</h3>
        <p className="text-xs text-muted-foreground">
          After a member uses a one-time device link we ask whether the file arrived. The first “yes” for a reader
          removes the “untested” note for everyone; a “no” is flagged below.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
      <ul className="divide-y divide-border">
        {data.methods.map((m) => {
          const isNew = m.verified && m.verifiedAt && Date.now() - new Date(m.verifiedAt).getTime() < NEW_FOR_MS;
          return (
            <li key={m.readerId} className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="w-44 font-medium flex items-center gap-2">
                {m.verified ? (
                  <CheckCircle className="w-4 h-4 text-green-600" aria-label="verified" />
                ) : (
                  <Circle className="w-4 h-4 text-foreground/30" aria-label="not verified" />
                )}
                {m.label}
              </span>
              <span className="text-xs">
                {m.verified ? (
                  <>
                    Verified {m.verifiedAt ? new Date(m.verifiedAt).toLocaleDateString() : ''}
                    {isNew && <span className="ml-1 rounded bg-green-600/15 text-green-700 px-1.5 py-0.5">new</span>}
                  </>
                ) : (
                  'Not verified'
                )}
              </span>
              <span className="text-xs text-muted-foreground">
                {m.yes} yes · {m.no} no · {m.pending} waiting
              </span>
              {m.noLast30Days > 0 && (
                <span className="text-xs text-amber-700 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" /> {m.noLast30Days} “no” in the last 30 days
                </span>
              )}
              {m.verified && (
                <button
                  type="button"
                  onClick={() => void reset(m)}
                  disabled={busy === m.readerId}
                  className="ml-auto text-xs underline text-red-600 disabled:opacity-50"
                >
                  Reset
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {data.history.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Recent answers ({data.history.length})</summary>
          <ul className="mt-2 space-y-1">
            {data.history.map((h, i) => (
              <li key={`${h.readerId}-${h.answeredAt}-${i}`}>
                {new Date(h.answeredAt).toLocaleString()} — {labelOf(h.readerId)}:{' '}
                <span className={h.answer === 'no' ? 'text-amber-700 font-medium' : ''}>{h.answer}</span> (
                {h.via === 'email' ? 'email' : 'library'})
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
