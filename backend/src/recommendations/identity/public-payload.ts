import * as crypto from 'crypto';

/** Dataset-only node fields that must never reach a public response. */
export const DATASET_ONLY_NODE_FIELDS = ['identifiers', 'aliases', 'previous_ids', 'merges'] as const;

export type GraphMode = 'dataset' | 'tables';

/**
 * The mandatory strip on EVERY public read, in both flag modes (PRD 17, 8.1).
 * Always removes identifiers, aliases, previous_ids and merges from every node. Removes `uid` in `dataset`
 * mode, because a stored payload's uid is only trustworthy when the assembler emitted it (tables mode).
 * Never mutates its input and never reorders keys, so a payload that carries none of these fields comes
 * back byte-identical.
 */
export function toPublicPayload<T>(payload: T, mode: GraphMode): T {
  const p = payload as any;
  if (!p || typeof p !== 'object' || !Array.isArray(p.nodes)) return payload;
  const drop = new Set<string>(DATASET_ONLY_NODE_FIELDS);
  if (mode === 'dataset') drop.add('uid');
  let changed = false;
  const nodes = p.nodes.map((n: any) => {
    if (!n || typeof n !== 'object') return n;
    let has = false;
    for (const k of drop) if (k in n) has = true;
    if (!has) return n;
    changed = true;
    return Object.fromEntries(Object.entries(n).filter(([k]) => !drop.has(k)));
  });
  return (changed ? { ...p, nodes } : payload) as T;
}

/** Removes `uid` from every node (used when comparing assembled and stored payloads). */
export function withoutUid<T>(payload: T): T {
  const p = payload as any;
  if (!p || !Array.isArray(p.nodes)) return payload;
  return { ...p, nodes: p.nodes.map((n: any) => (n && 'uid' in n ? Object.fromEntries(Object.entries(n).filter(([k]) => k !== 'uid')) : n)) } as T;
}

/** JSON with object keys sorted at every depth, so equal data always serializes equally. */
export function canonicalJson(value: unknown): string {
  const walk = (v: any): any => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .filter((k) => v[k] !== undefined)
          .map((k) => [k, walk(v[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

export const sha256Hex = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export const checksumOf = (value: unknown) => sha256Hex(canonicalJson(value));
