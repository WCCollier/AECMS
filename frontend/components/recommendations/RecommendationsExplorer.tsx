'use client';

import dynamic from 'next/dynamic';
import { useState, type ReactNode } from 'react';
import type { RecPayload } from '@/lib/recommendations';
import { Catalogue } from './Catalogue';

const RecommendationsGraph = dynamic(() => import('./RecommendationsGraph'), {
  ssr: false,
  loading: () => <div className="h-[320px] rounded-xl border border-border bg-surface md:h-[480px]" aria-hidden="true" />,
});

interface Props {
  payload: RecPayload;
  /** Rendered between the graph and the catalogue. */
  callouts: ReactNode;
}

/** Holds the highlight shared by the graph and the catalogue. */
export function RecommendationsExplorer({ payload, callouts }: Props) {
  const [highlight, setHighlight] = useState<string | null>(null);
  return (
    <>
      <RecommendationsGraph nodes={payload.nodes} edges={payload.edges} highlightId={highlight} />
      {callouts}
      <Catalogue nodes={payload.nodes} edges={payload.edges} shortlist={payload.shortlist} onHighlight={setHighlight} />
    </>
  );
}
