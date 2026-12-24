'use client';

import { useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import useSWR from 'swr';
import { AlertTriangle, CheckCircle, ChevronLeft, Download, Link2, Send, X } from 'lucide-react';
import { Button } from '@/components/ui';
import api from '@/lib/api';
import { fetcher } from '@/lib/swr';
import type { LibraryFileTarget } from '@/types';
import { KINDLE_READER_ID, READER_GUIDES, type ReaderGuide } from './readerGuides';

interface Props {
  target: LibraryFileTarget;
  onClose: () => void;
  /** Open the existing Kindle wizard (unchanged). */
  onKindle: () => void;
  /** Authenticated in-app download of this file. */
  onDownload: () => void;
}

export const DEVICE_LINK_STATUS_URL = '/digital-products/device-link-methods';

interface MintedLink {
  url: string;
  expiresAt: string;
}

function useCountdown(expiresAt: string | null): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setLeft(Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  return left;
}

function DeviceLinkPanel({
  fileId,
  readerId,
  readerLabel,
  verified,
}: {
  fileId: string;
  readerId: string;
  readerLabel: string;
  verified: boolean;
}) {
  const [link, setLink] = useState<MintedLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const left = useCountdown(link?.expiresAt ?? null);
  const expired = link !== null && left === 0;

  const mint = async () => {
    setBusy(true);
    setError('');
    try {
      // The reader id lets the server ask "did it arrive?" afterwards (FR-021 verification).
      const res = await api.post<MintedLink>(`/digital-products/library/files/${fileId}/device-link`, { readerId });
      setLink(res.data);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      setError(
        status === 429
          ? 'Too many requests for this title today. Please try again later.'
          : 'Could not create a link. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-border rounded-lg p-4 mt-4">
      <p className="text-sm font-medium flex items-center gap-2 mb-1">
        <Link2 className="w-4 h-4" /> Get a link for my device
      </p>
      <p className="text-xs text-foreground/60 mb-3">
        A one-time link that works for 15 minutes, in a browser on your device (no sign-in needed). Anyone who
        opens it first can take the file, so don’t share it.
      </p>
      {verified ? (
        <p className="text-xs text-green-600 mb-3 flex items-center gap-1" data-testid="device-link-confirmed">
          <CheckCircle className="w-3 h-3" /> Readers have confirmed this works on {readerLabel}.
        </p>
      ) : (
        <p className="text-xs text-amber-600 mb-3 flex items-center gap-1" data-testid="device-link-untested">
          <AlertTriangle className="w-3 h-3 shrink-0" /> Untested on {readerLabel} — it may not work. After you use
          it we’ll ask whether the file arrived, so we can tell other readers.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-500 mb-2">
          {error}
        </p>
      )}
      {link && !expired ? (
        <div className="space-y-3">
          <div className="bg-white p-3 inline-block rounded" aria-label="QR code for the device link">
            <QRCode value={link.url} size={160} />
          </div>
          <input
            readOnly
            value={link.url}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full text-xs font-mono px-2 py-1 rounded border border-foreground/20 bg-background"
          />
          <p className="text-xs text-foreground/60">
            Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}. The link works once.
          </p>
        </div>
      ) : (
        <Button size="sm" variant="outline" onClick={mint} isLoading={busy}>
          {expired ? 'Create a new link' : 'Create link / QR code'}
        </Button>
      )}
    </div>
  );
}

function GuideScreen({
  guide,
  target,
  deviceLinkVerified,
  onBack,
  onDownload,
}: {
  guide: ReaderGuide;
  target: LibraryFileTarget;
  /** The device-link route has been confirmed working on this reader (public status). */
  deviceLinkVerified: boolean;
  onBack: () => void;
  onDownload: () => void;
}) {
  // Once the route is confirmed, the "link is untested" steps go away; every other note stays.
  const steps = guide.steps.filter((s) => !(deviceLinkVerified && s.about === 'device-link'));
  return (
    <div>
      <button type="button" onClick={onBack} className="text-sm text-foreground/60 flex items-center gap-1 mb-3">
        <ChevronLeft className="w-4 h-4" /> All readers
      </button>
      <h3 className="font-semibold mb-1">{guide.label}</h3>
      <p className="text-sm text-foreground/70 mb-3">{guide.intro}</p>

      <ol className="space-y-2 text-sm list-decimal pl-5">
        {steps.map((s) => (
          <li key={s.text}>
            {s.text}
            {!s.verified && (
              <span className="ml-1 inline-flex items-center gap-1 text-xs text-amber-600">
                <AlertTriangle className="w-3 h-3" /> not verified
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className="text-xs text-foreground/50 mt-3">(How this works varies by model and firmware.)</p>

      <div className="mt-4">
        <Button size="sm" onClick={onDownload}>
          <Download className="w-3 h-3 mr-1" />
          Download {target.format.toUpperCase()} here
        </Button>
      </div>

      {guide.deviceLink === 'untested' && (
        <DeviceLinkPanel
          fileId={target.fileId}
          readerId={guide.id}
          readerLabel={guide.label}
          verified={deviceLinkVerified}
        />
      )}

      {guide.sources.length > 0 && (
        <p className="text-xs text-foreground/50 mt-4">
          Sources:{' '}
          {guide.sources.map((s, i) => (
            <span key={s.url}>
              {i > 0 && ' · '}
              <a href={s.url} target="_blank" rel="noopener noreferrer" className="underline">
                {s.label}
              </a>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** "Send to my e-reader": pick a reader → Kindle wizard, or a per-reader guide + optional device link. */
export function ReaderPicker({ target, onClose, onKindle, onDownload }: Props) {
  const [selected, setSelected] = useState<ReaderGuide | null>(null);
  // Public, booleans only. While loading or on error everything counts as unverified (safe default).
  const { data: status } = useSWR<{ methods: Record<string, boolean> }>(DEVICE_LINK_STATUS_URL, fetcher);
  const kindleOk = target.format === 'epub' || target.format === 'pdf';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Send to my e-reader"
    >
      <div className="bg-surface border border-border rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 className="font-semibold text-lg">Send to my e-reader</h2>
            <p className="text-xs text-foreground/60">
              {target.productName} · {target.format.toUpperCase()}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-foreground/50">
            <X className="w-5 h-5" />
          </button>
        </div>

        {selected ? (
          <GuideScreen
            guide={selected}
            target={target}
            deviceLinkVerified={status?.methods?.[selected.id] === true}
            onBack={() => setSelected(null)}
            onDownload={onDownload}
          />
        ) : (
          <ul className="space-y-2">
            {kindleOk && (
              <li key={KINDLE_READER_ID}>
                <button
                  type="button"
                  onClick={onKindle}
                  className="w-full text-left px-4 py-3 rounded-lg border border-border hover:bg-foreground/5 flex items-center gap-2"
                >
                  <Send className="w-4 h-4" /> Kindle <span className="text-xs text-foreground/50">(sent by email)</span>
                </button>
              </li>
            )}
            {READER_GUIDES.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  onClick={() => setSelected(g)}
                  className="w-full text-left px-4 py-3 rounded-lg border border-border hover:bg-foreground/5"
                >
                  {g.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
