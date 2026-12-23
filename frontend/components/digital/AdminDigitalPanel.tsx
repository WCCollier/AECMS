'use client';

import useSWR from 'swr';
import { AlertTriangle } from 'lucide-react';
import adminApi from '@/lib/adminApi';

const adminFetcher = (url: string) => adminApi.get(url).then((r) => r.data);

interface AnomalyRow {
  kind: 'rate_limit_refusals' | 'high_volume' | 'many_ips';
  userId: string;
  email: string | null;
  productId: string | null;
  productName: string | null;
  count: number;
  windowHours: number;
  lastAt: string | null;
}

const LABELS: Record<AnomalyRow['kind'], (r: AnomalyRow) => string> = {
  rate_limit_refusals: (r) => `${r.count} daily-limit refusals in ${Math.round(r.windowHours / 24)} days`,
  high_volume: (r) => `${r.count} deliveries in ${r.windowHours} h across titles`,
  many_ips: (r) => `${r.count} different networks in ${r.windowHours} h`,
};

/**
 * Digital items are delivered through the buyer's permanent library (no per-order tokens),
 * so there is nothing to regenerate or extend. This panel shows the staff-visible anomaly
 * report from the download log instead.
 */
export function AdminDigitalPanel({ orderId: _orderId }: { orderId?: string }) {
  const { data, isLoading } = useSWR<{ data?: unknown } | AnomalyRow[]>(
    '/digital-products/anomalies',
    adminFetcher,
  );

  const unwrap = (v: unknown): AnomalyRow[] => {
    if (Array.isArray(v)) return v as AnomalyRow[];
    if (v && typeof v === 'object' && 'data' in v) return unwrap((v as { data: unknown }).data);
    return [];
  };
  const rows = unwrap(data);

  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground/60">
        Digital items on this order are delivered through the buyer&apos;s permanent library (unlimited
        downloads, no expiring links). Unusual download activity is flagged below.
      </p>
      {isLoading ? (
        <p className="text-sm text-foreground/50 animate-pulse">Loading download activity…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-foreground/50">No unusual download activity.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r, i) => (
            <li key={`${r.kind}-${r.userId}-${r.productId ?? ''}-${i}`} className="flex items-start gap-2 text-sm p-3 rounded-lg border border-amber-500/30 bg-amber-500/5">
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
              <div>
                <p className="font-medium">{r.email ?? r.userId}{r.productName ? ` — ${r.productName}` : ''}</p>
                <p className="text-xs text-foreground/60">
                  {LABELS[r.kind](r)}
                  {r.lastAt ? ` · last ${new Date(r.lastAt).toLocaleString()}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
