'use client';

import useSWR from 'swr';
import { fetcher } from '@/lib/swr';
import type { LibraryItem } from '@/types';
import { LibraryList } from './DigitalLibraryPanel';

interface Props {
  /** Kept for the order-confirmation call site; the library is per member, not per order. */
  orderId?: string;
  showAccountHint?: boolean;
}

/**
 * Order confirmation: a digital purchase lands in the member's permanent library
 * (no emailed or expiring links), so show the library right here.
 */
export function DigitalDownloadsPanel({ showAccountHint = false }: Props) {
  const { data: items, isLoading } = useSWR<LibraryItem[]>('/digital-products/library', fetcher);

  if (isLoading || !items || items.length === 0) return null;

  return (
    <div className="mt-6">
      <LibraryList items={items} heading="Your Digital Library" />
      {showAccountHint && (
        <p className="text-xs text-foreground/50 -mt-3 mb-3">
          Your library is always available from your{' '}
          <a href="/account" className="underline hover:text-foreground transition-colors">Account page</a>.
        </p>
      )}
    </div>
  );
}
