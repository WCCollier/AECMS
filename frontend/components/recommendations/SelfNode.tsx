'use client';

import { useState } from 'react';
import type { RecNode } from '@/lib/recommendations';
import type { SelfBook, SelfNode } from '@/lib/readingList/api';
import { useReadingList } from './ReadingListContext';

const BTN = 'rounded border border-border px-2 py-0.5 text-xs font-medium hover:border-accent/50 disabled:opacity-50';
const FEW = 5;

/**
 * "This is me" on a reviewer or author card. A private preference: it only shapes the member's own For You and Focus views
 * (no verification, no effect on the graph). Renders nothing unless the member has a reading list and the node has a uid.
 */
export function SelfNodeControl({ node }: { node: RecNode }) {
  const rl = useReadingList();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!rl || rl.slot !== 'control' || !node.uid || (node.type !== 'reviewer' && node.type !== 'author')) return null;

  const linked = rl.list?.self_node ?? null;
  const isMe = linked?.id === node.uid;
  const run = async (id: string | null) => {
    setBusy(true);
    setError('');
    try {
      await rl.linkSelf(id);
    } catch {
      setError('Could not save that. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" onClick={(e) => e.stopPropagation()}>
      {isMe ? (
        <>
          <span className="text-text-muted" data-testid="self-linked">
            Linked as you{linked.status !== 'active' ? ' (no longer in the graph)' : ''} ·
          </span>
          <button type="button" disabled={busy} onClick={() => void run(null)} className={BTN} aria-label={`Unlink ${node.name} from you`}>
            Unlink
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(node.uid as string)}
          className={BTN}
          aria-label={linked ? `This is me: switch my link from ${linked.name} to ${node.name}` : `This is me: link ${node.name} to you`}
          title="Private to you: keeps this person out of your own Taste Matches and Next Reads"
        >
          This is me
        </button>
      )}
      {error && <span role="alert" className="text-red-600">{error}</span>}
    </span>
  );
}

/** The prompt, presentational so the explorer (context) and the account page (own state) share it. */
export function SelfBooksPromptView({
  selfNode,
  books,
  onMarkAll,
  onDismiss,
}: {
  selfNode: Pick<SelfNode, 'name'>;
  books: SelfBook[];
  onMarkAll: (ids: string[]) => Promise<void>;
  onDismiss: (ids: string[]) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  if (books.length === 0) return null;
  const ids = books.map((b) => b.id);
  const act = async (fn: (ids: string[]) => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn(ids);
    } catch {
      setError('Could not save that. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const shown = all ? books : books.slice(0, FEW);
  return (
    <section aria-label="Your graphed reviews" className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
      <p>
        You have {books.length} graphed review{books.length === 1 ? '' : 's'} under <strong>{selfNode.name}</strong> not yet in your reading list. Mark {books.length === 1 ? 'it' : 'them all'} as read?
      </p>
      <ul className={`mt-2 space-y-0.5 text-xs text-text-muted ${all ? 'max-h-48 overflow-y-auto' : ''}`} aria-label="Books to mark as read">
        {shown.map((b) => (
          <li key={b.id}>{b.name}{b.author ? ` — ${b.author}` : ''}</li>
        ))}
      </ul>
      {books.length > FEW && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="mt-1 text-xs text-accent hover:underline">
          {all ? 'Show fewer' : `Show all ${books.length}`}
        </button>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void act(onMarkAll)} className="rounded-md bg-accent px-3 py-1 text-xs font-medium text-white disabled:opacity-50">
          Mark all as read
        </button>
        <button type="button" disabled={busy} onClick={() => void act(onDismiss)} className={BTN}>
          Not now
        </button>
        {error && <span role="alert" className="text-xs text-red-600">{error}</span>}
      </div>
    </section>
  );
}

/** Explorer wrapper: shows the prompt for the linked node while it has unmarked, undismissed graphed reviews. */
export function SelfBooksPrompt() {
  const rl = useReadingList();
  const self = rl?.list?.self_node;
  if (!rl || rl.slot !== 'control' || !self || self.status !== 'active') return null;
  return <SelfBooksPromptView selfNode={self} books={rl.list?.unmarked_self_books ?? []} onMarkAll={rl.markSelfRead} onDismiss={rl.dismissSelf} />;
}
