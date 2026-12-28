/** Pure merge rules of the reading list (PRD 17, 9.1). No database access, so they are unit tested directly. */

export interface RatingState {
  rating: number | null;
  rating_source: string | null;
}

export interface RatingOutcome extends RatingState {
  changed: boolean;
  /** True when an import replaced a rating the member had set by hand. */
  replacedManual: boolean;
}

/** Import rating rule: manual is never overwritten (unless replace_edited_ratings); a blank or zero never clears. */
export function applyImportRating(existing: RatingState, incoming: number | null | undefined, replaceEdited: boolean): RatingOutcome {
  const keep: RatingOutcome = { ...existing, changed: false, replacedManual: false };
  if (!incoming || incoming < 1 || incoming > 5) return keep;
  if (existing.rating === null || existing.rating === undefined) return { rating: incoming, rating_source: 'import', changed: true, replacedManual: false };
  if (existing.rating_source === 'import') {
    return existing.rating === incoming ? keep : { rating: incoming, rating_source: 'import', changed: true, replacedManual: false };
  }
  if (replaceEdited && existing.rating !== incoming) return { rating: incoming, rating_source: 'import', changed: true, replacedManual: true };
  return keep;
}

export interface MergeableRow extends RatingState {
  read_at: Date | null;
  source: string;
  match_method: string | null;
  created_at: Date;
  updated_at: Date;
}

/** Collision rule for the merge hook (9.1 step 3): a manual rating wins, else the higher; later read_at; older row's provenance. */
export function mergeCollidingRows(a: MergeableRow, b: MergeableRow): Pick<MergeableRow, 'rating' | 'rating_source' | 'read_at' | 'source' | 'match_method' | 'created_at'> {
  const rated = [a, b].filter((r) => r.rating !== null);
  let rating: number | null = null;
  let rating_source: string | null = null;
  if (rated.length === 1) ({ rating, rating_source } = rated[0]);
  else if (rated.length === 2) {
    const manual = rated.filter((r) => r.rating_source === 'manual');
    let pick: MergeableRow;
    if (manual.length === 1) pick = manual[0];
    else if (manual.length === 2) pick = a.updated_at.getTime() >= b.updated_at.getTime() ? a : b;
    else pick = (a.rating as number) >= (b.rating as number) ? a : b;
    ({ rating, rating_source } = pick);
  }
  const dates = [a.read_at, b.read_at].filter((d): d is Date => !!d);
  const read_at = dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null;
  const older = a.created_at.getTime() <= b.created_at.getTime() ? a : b;
  return { rating, rating_source, read_at, source: older.source, match_method: older.match_method, created_at: older.created_at };
}

export const toDate = (s: string | null | undefined): Date | null => {
  if (!s) return null;
  const d = new Date(`${s}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : d;
};

export const dayString = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

/** Strips ASCII and C1 control characters and clamps. */
export const cleanText = (s: string | null | undefined, max: number): string => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Validates the retained `identifiers` object: at most 8 entries of at most 20 characters, keyed by identifier kind. */
export function cleanIdentifiers(raw: unknown): Record<string, string[]> | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const out: Record<string, string[]> = {};
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z_]{1,24}$/.test(k) || !Array.isArray(v)) return 'invalid';
    const vals: string[] = [];
    for (const x of v) {
      if (typeof x !== 'string' || x.length === 0 || x.length > 20) return 'invalid';
      vals.push(x);
      if (++n > 8) return 'invalid';
    }
    if (vals.length) out[k] = vals;
  }
  return Object.keys(out).length ? out : null;
}
