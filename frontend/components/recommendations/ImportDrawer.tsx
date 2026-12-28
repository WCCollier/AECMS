'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RecNode } from '@/lib/recommendations';
import { detectAdapter } from '@/lib/readingList/adapters';
import type { AdapterParseResult } from '@/lib/readingList/adapters/types';
import { readCsvFile, CsvError } from '@/lib/readingList/csv';
import { buildMatcher } from '@/lib/readingList/matcher';
import { countEditedRatingChanges, matchAll, prepareImport, summarize, type Matched, type PreparedImport } from '@/lib/readingList/importFlow';
import { importChunked, loadMatchIndex, setKeepUnmatched, type ImportResponse, type ListItem } from '@/lib/readingList/api';
import { unmatchedStore } from '@/lib/readingList/localStore';
import { FuzzyReview } from './FuzzyReview';
import { useOverlay } from './useOverlay';

export const PRIVACY_STATEMENT =
  "We store which books in this graph you've read and your ratings. Books we can't match stay in this browser unless you choose to keep them on our servers. We never store your reviews or notes, and we never see your file.";

type Step = 'choose' | 'parsing' | 'summary' | 'importing' | 'done';

interface Props {
  open: boolean;
  onClose: () => void;
  userId: string;
  existing: ListItem[];
  keepUnmatched: boolean;
  /** Payload nodes, for showing candidate names. */
  nodes: RecNode[];
  onDone: () => void | Promise<void>;
}

/** Full-screen sheet below 640 px, side drawer above. A focus-trapped dialog that restores focus and closes on Esc. */
export function ImportDrawer({ open, onClose, userId, existing, keepUnmatched, nodes, onDone }: Props) {
  const [step, setStep] = useState<Step>('choose');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [rows, setRows] = useState<Matched[]>([]);
  const [parsed, setParsed] = useState<AdapterParseResult | null>(null);
  const [skipped, setSkipped] = useState<Set<Matched>>(new Set());
  const [replaceEdited, setReplaceEdited] = useState(false);
  const [prepared, setPrepared] = useState<PreparedImport | null>(null);
  const [result, setResult] = useState<ImportResponse | null>(null);
  const [keep, setKeep] = useState(keepUnmatched);
  const dialog = useRef<HTMLDivElement>(null);
  // Also closes from the page's single Escape handler when focus is outside the dialog (its own onKeyDown covers focus inside).
  useOverlay(open, onClose);
  const opener = useRef<Element | null>(null);

  const reset = useCallback(() => {
    setStep('choose'); setError(''); setProgress(null); setRows([]); setParsed(null); setSkipped(new Set()); setReplaceEdited(false); setPrepared(null); setResult(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    setKeep(keepUnmatched);
    reset();
    dialog.current?.querySelector<HTMLElement>('input,button')?.focus();
    return () => (opener.current as HTMLElement | null)?.focus?.();
  }, [open, reset, keepUnmatched]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Tab' && dialog.current) {
      const f = [...dialog.current.querySelectorAll<HTMLElement>('button,input,a[href],[tabindex]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute('disabled'));
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const onFile = async (file: File) => {
    setError('');
    setStep('parsing');
    try {
      const table = await readCsvFile(file);
      const adapter = detectAdapter(table.headers);
      if (!adapter) throw new CsvError("This doesn't look like a Goodreads export. Export your library from Goodreads (My Books, Import and export) and choose that .csv file.");
      const result = adapter.parse(table.rows);
      setParsed(result);
      const { index } = await loadMatchIndex(userId);
      const matched = await matchAll(result.books, buildMatcher(index), (done, total) => setProgress({ done, total }));
      setRows(matched);
      setStep('summary');
    } catch (err: any) {
      setError(err instanceof CsvError ? err.message : err?.response?.status === 404 ? 'The reading list is not available right now.' : 'Something went wrong reading that file.');
      setStep('choose');
    }
  };

  const review = rows.filter((r) => (r.outcome.kind === 'fuzzy' || r.outcome.kind === 'ambiguous') && !r.decision && !skipped.has(r));
  const summary = summarize(rows);

  const decide = (row: Matched, uid: string | 'none') => setRows((rs) => rs.map((r) => (r === row ? { ...r, decision: uid === 'none' ? 'none' : { uid } } : r)));

  // The count of hand-set ratings a replace would change, shown next to the checkbox.
  const editedCount = useMemo(() => {
    if (step !== 'summary') return 0;
    const items = rows.flatMap((r) => (r.outcome.kind === 'matched' ? [{ node_id: r.outcome.uid, rating: r.book.rating }] : r.decision && r.decision !== 'none' ? [{ node_id: r.decision.uid, rating: r.book.rating }] : []));
    return countEditedRatingChanges(existing, items as any);
  }, [rows, existing, step]);

  const run = async () => {
    setStep('importing');
    setError('');
    try {
      const prep = await prepareImport(rows, { source: 'goodreads' });
      setPrepared(prep);
      if (keep !== keepUnmatched) await setKeepUnmatched(keep);
      const toSend = [...prep.matched, ...(keep ? prep.unmatched.map((u) => u.item) : [])];
      const res = await importChunked(toSend, replaceEdited, (done, total) => setProgress({ done, total }));
      if (!keep) await unmatchedStore().putMany(userId, prep.unmatched.map((u) => u.record));
      else await unmatchedStore().remove(userId, prep.unmatched.map((u) => u.record.source_key));
      setResult(res);
      setStep('done');
      await onDone();
    } catch (err: any) {
      setError(err?.response?.status === 429 ? 'You have imported a lot in the last hour. Please try again later.' : err?.response?.status === 413 ? 'That chunk was too large to upload.' : 'The import did not finish. Nothing was lost. Try again.');
      setStep('summary');
    }
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-black/60" onClick={onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Import your Goodreads list"
        onKeyDown={onKeyDown}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full flex-col overflow-y-auto bg-background p-4 sm:w-[28rem] sm:border-l sm:border-border"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold">Import from Goodreads</h2>
          <button type="button" onClick={onClose} className="rounded border border-border px-2 py-1 text-xs hover:border-accent/50">Close</button>
        </div>
        <p className="mb-4 rounded-lg border border-border bg-surface p-3 text-xs">{PRIVACY_STATEMENT}</p>
        {error && <p role="alert" className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500">{error}</p>}

        {step === 'choose' && (
          <div>
            <label className="block text-sm font-medium" htmlFor="rl-file">Your Goodreads export (.csv)</label>
            <input id="rl-file" type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} className="mt-2 block w-full text-sm" />
            <p className="mt-2 text-xs text-text-muted">The file is read in this browser. Only the books we can match leave your device.</p>
          </div>
        )}

        {(step === 'parsing' || step === 'importing') && (
          <div role="status" aria-live="polite">
            <p className="text-sm">{step === 'parsing' ? 'Reading and matching your file…' : 'Importing…'}</p>
            {progress && (
              <div className="mt-2 h-2 w-full overflow-hidden rounded bg-surface" aria-label="Progress">
                <div className="h-2 bg-accent" style={{ width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` }} />
              </div>
            )}
          </div>
        )}

        {step === 'summary' && (
          <div className="space-y-4">
            <ul className="text-sm" aria-label="Match summary">
              <li><strong>{summary.matched}</strong> matched</li>
              <li><strong>{summary.needsReview}</strong> need review</li>
              <li><strong>{summary.notInGraph}</strong> not in the graph yet</li>
              {parsed && parsed.skippedOtherShelves > 0 && <li className="text-text-muted">{parsed.skippedOtherShelves} skipped (other shelves)</li>}
            </ul>
            {review.length > 0 && (
              <FuzzyReview rows={review} nodeById={nodeById} onResolve={decide} onSkip={(r) => setSkipped((s) => new Set(s).add(r))} title="Is this the same book?" />
            )}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="mt-0.5" />
              <span>Keep books that aren&apos;t in the graph yet on our servers, so they can match later on any device. <span className="text-text-muted">(Off: they stay in this browser only.)</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={replaceEdited} onChange={(e) => setReplaceEdited(e.target.checked)} className="mt-0.5" />
              <span>Replace my edited ratings with Goodreads ratings <span className="text-text-muted">({editedCount} would change)</span></span>
            </label>
            <button type="button" onClick={() => void run()} className="w-full rounded-md bg-accent px-3 py-2 text-sm font-medium text-white hover:opacity-90">
              Import {summary.matched} book{summary.matched === 1 ? '' : 's'}
            </button>
          </div>
        )}

        {step === 'done' && result && (
          <div role="status" className="space-y-3 text-sm">
            <p>Done. <strong>{result.totals.created}</strong> added, <strong>{result.totals.updated + result.totals.merged}</strong> updated, <strong>{result.totals.unchanged}</strong> unchanged{result.totals.rejected ? `, ${result.totals.rejected} not saved` : ''}.</p>
            {prepared && prepared.unmatched.length > 0 && (
              <p className="text-text-muted">{prepared.unmatched.length} book{prepared.unmatched.length === 1 ? '' : 's'} {keep ? 'kept on our servers' : 'stay in this browser only'} until they&apos;re in the graph.</p>
            )}
            <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-accent/50">Close</button>
          </div>
        )}
      </div>
    </div>
  );
}
