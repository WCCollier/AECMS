/**
 * Browser copy of the shared normalizer (PRD 17, 8.4 and 9.0). It MUST stay identical, apart from this header,
 * to backend/src/recommendations/identity/normalize.ts: __tests__/lib/readingList/normalize.test.ts diffs the two
 * sources and the shared golden-vectors.json files in CI. Edit both together, never one.
 * Everything here produces lookup HINTS, never identity.
 */

const MAX_KEY = 400;

/** Lowercase, strip diacritics and apostrophes, and reduce to space-separated [a-z0-9] tokens. */
function baseTokens(input: string): string[] {
  const s = String(input ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2019\u2018`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return s ? s.split(/\s+/) : [];
}

/** "j r r tolkien" -> "jrr tolkien": two or more consecutive single-letter tokens become one. */
function collapseInitials(tokens: string[]): string[] {
  const out: string[] = [];
  let run = '';
  const flush = () => {
    if (run) out.push(run);
    run = '';
  };
  let runLen = 0;
  for (const t of tokens) {
    if (t.length === 1 && /\p{L}/u.test(t)) {
      run += t;
      runLen++;
    } else {
      if (runLen === 1) {
        out.push(run);
        run = '';
      } else flush();
      runLen = 0;
      out.push(t);
    }
  }
  if (runLen === 1) out.push(run);
  else flush();
  return out;
}

const ARTICLES = new Set(['the', 'a', 'an']);

/**
 * Drops one trailing parenthetical that carries a series number, in the three shapes real exports use:
 * "(Ashfall, #3)", "(After Moses #1)" and "(The Shadows of Time Book 1)". Other parentheticals such as
 * "(A Novel)" or "(Illustrated Edition)" are subtitles and stay.
 */
function stripSeries(title: string): string {
  return title.replace(/\s*\([^()]*(?:#\s*\d+|\bBook\s+\d+)[^()]*\)\s*$/iu, '');
}

export function normTitle(title: string): string {
  let tokens = baseTokens(stripSeries(String(title ?? '')));
  if (tokens.length > 1 && ARTICLES.has(tokens[0])) tokens = tokens.slice(1);
  return collapseInitials(tokens).join(' ');
}

/** "Last, First" -> "first last"; only the first of several authors ("A; B") is used. */
export function normAuthor(author: string): string {
  let a = String(author ?? '').split(';')[0].trim();
  const comma = a.split(',');
  if (comma.length === 2 && comma[0].trim() && comma[1].trim()) a = `${comma[1].trim()} ${comma[0].trim()}`;
  return collapseInitials(baseTokens(a)).join(' ');
}

/** Last name plus first initial, used for fuzzy and fallback matching: "J. R. R. Tolkien" -> "tolkien j". */
export function authorKey(author: string): string {
  const tokens = normAuthor(author).split(' ').filter(Boolean);
  if (tokens.length === 0) return '';
  if (tokens.length === 1) return tokens[0];
  return `${tokens[tokens.length - 1]} ${tokens[0][0]}`;
}

/** `book|titleKey|authorKey` for books, `p|nameKey` for people; capped at 400 characters. */
export function matchKey(kind: string, name: string, author?: string | null): string {
  const key = kind === 'book' ? `book|${normTitle(name)}|${authorKey(author ?? '')}` : `p|${normAuthor(name)}`;
  return key.slice(0, MAX_KEY);
}

function isbn13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** A checksum-valid ISBN-13, converting ISBN-10; null when the value is not a valid ISBN. */
export function isbnTo13(input: string): string | null {
  const raw = String(input ?? '')
    .replace(/^=?"?/, '')
    .replace(/"?$/, '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
  if (/^\d{13}$/.test(raw)) {
    return isbn13CheckDigit(raw.slice(0, 12)) === Number(raw[12]) && /^97[89]/.test(raw) ? raw : null;
  }
  if (/^\d{9}[\dX]$/.test(raw)) {
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += Number(raw[i]) * (10 - i);
    sum += raw[9] === 'X' ? 10 : Number(raw[9]);
    if (sum % 11 !== 0) return null;
    const first12 = `978${raw.slice(0, 9)}`;
    return first12 + isbn13CheckDigit(first12);
  }
  return null;
}

export const STRONG_IDENTIFIER_KINDS: readonly string[] = ['isbn', 'asin', 'goodreads_book_id'];

export interface NormalizedIdentifier {
  kind: string;
  value_norm: string;
  value_raw: string | null;
}

/** Normalizes one identifier by kind; null when the value is unusable (for example a bad ISBN checksum). */
export function normalizeIdentifier(kind: string, value: string): NormalizedIdentifier | null {
  const k = String(kind ?? '').trim().toLowerCase().slice(0, 24);
  const raw = String(value ?? '').trim();
  if (!k || !raw) return null;
  let norm: string | null;
  switch (k) {
    case 'isbn':
      norm = isbnTo13(raw);
      break;
    case 'asin':
      norm = /^[A-Za-z0-9]{10}$/.test(raw) ? raw.toUpperCase() : null;
      break;
    case 'goodreads_book_id':
    case 'goodreads_author_id':
      norm = /^\d{1,20}$/.test(raw) ? raw : null;
      break;
    case 'title_alias':
      norm = normTitle(raw) || null;
      break;
    case 'name_alias':
      norm = normAuthor(raw) || null;
      break;
    default:
      norm = raw.toLowerCase().replace(/\s+/g, ' ');
  }
  if (!norm || norm.length > 200) return null;
  return { kind: k, value_norm: norm, value_raw: raw !== norm ? raw.slice(0, 200) : null };
}
