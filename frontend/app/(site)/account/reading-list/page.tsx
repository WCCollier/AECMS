export const dynamic = 'force-dynamic';

import { Suspense } from 'react';
import { ReadingListClient } from './ReadingListClient';

export const metadata = { title: 'My Reading List', robots: { index: false, follow: false } };

export default function ReadingListPage() {
  return (
    <Suspense fallback={<div className="container mx-auto px-4 py-16 text-center text-foreground/60">Loading…</div>}>
      <ReadingListClient />
    </Suspense>
  );
}
