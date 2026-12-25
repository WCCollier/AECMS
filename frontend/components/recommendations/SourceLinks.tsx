import { sourceLinkModel, type RecEdge } from '@/lib/recommendations';

const REL = 'noopener noreferrer nofollow ugc';

/** The evidence links for one recommendation edge. */
export function SourceLinks({ edge }: { edge: Pick<RecEdge, 'source_url' | 'archive_url' | 'source_status'> }) {
  const m = sourceLinkModel(edge);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {m.unavailable && <span className="text-text-muted italic">Source unavailable</span>}
      {m.primary && (
        <a href={m.primary.href} target="_blank" rel={REL} className="text-accent hover:underline">
          {m.primary.label} <span className="text-text-muted">({m.primary.domain})</span>
        </a>
      )}
      {m.secondary && (
        <a href={m.secondary.href} target="_blank" rel={REL} className="text-text-muted hover:text-accent hover:underline">
          {m.secondary.label}
        </a>
      )}
    </span>
  );
}
