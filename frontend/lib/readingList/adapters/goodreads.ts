import { isbnTo13 } from '../normalize';
import type { AdapterParseResult, ImportedBook, ReadingListAdapter } from './types';

/**
 * Goodreads library export. Verified against a real export on 2026-12-27 (PRD 17, 9.6): 23 columns,
 * UTF-8 without BOM, LF line endings.
 *
 * Required for detect(): Title, Author, My Rating, Exclusive Shelf.
 * Read when present: Book Id, ISBN, ISBN13, Additional Authors, Date Read.
 * My Review, Private Notes, Spoiler, Recommended For and Recommended By are never read, so they cannot reach state.
 */
export const GOODREADS_REQUIRED = ['Title', 'Author', 'My Rating', 'Exclusive Shelf'] as const;
export const GOODREADS_OPTIONAL = ['Book Id', 'ISBN', 'ISBN13', 'Additional Authors', 'Date Read'] as const;
export const GOODREADS_HEADER = [
  'Book Id', 'Title', 'Author', 'Author l-f', 'Additional Authors', 'ISBN', 'ISBN13', 'My Rating', 'Publisher', 'Binding',
  'Number of Pages', 'Year Published', 'Original Publication Year', 'Date Read', 'Date Added', 'Bookshelves',
  'Bookshelves with positions', 'Exclusive Shelf', 'My Review', 'Spoiler', 'Private Notes', 'Read Count', 'Owned Copies',
] as const;

/** Goodreads writes ISBN cells as Excel text formulas: `="0756404746"` after CSV parsing, `=""` when empty. */
export function cleanIsbnCell(raw: string): string {
  return String(raw ?? '').replace(/^="?/, '').replace(/"$/, '').replace(/[\s-]/g, '');
}

/** `2023/05/14` (or `2023-05-14`) -> `2023-05-14`; anything else -> undefined. */
export function parseGoodreadsDate(raw: string): string | undefined {
  const m = /^\s*(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s*$/.exec(raw ?? '');
  if (!m) return undefined;
  const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? undefined : iso;
}

export const goodreadsAdapter: ReadingListAdapter = {
  id: 'goodreads',
  label: 'Goodreads',

  detect(headers) {
    const have = new Set(headers.map((h) => h.trim()));
    return GOODREADS_REQUIRED.every((h) => have.has(h));
  },

  parse(rows): AdapterParseResult {
    const books: ImportedBook[] = [];
    let skippedOtherShelves = 0;
    let skippedInvalid = 0;
    for (const row of rows) {
      const shelf = (row['Exclusive Shelf'] ?? '').trim();
      if (shelf !== 'read') {
        skippedOtherShelves++;
        continue;
      }
      const title = (row['Title'] ?? '').trim();
      if (!title) {
        skippedInvalid++;
        continue;
      }
      const isbns: string[] = [];
      for (const cell of [row['ISBN13'], row['ISBN']]) {
        const v = isbnTo13(cleanIsbnCell(cell ?? ''));
        if (v && !isbns.includes(v)) isbns.push(v);
      }
      const r = Number.parseInt((row['My Rating'] ?? '').trim(), 10);
      const rating = (Number.isInteger(r) && r >= 1 && r <= 5 ? r : 0) as ImportedBook['rating'];
      const id = (row['Book Id'] ?? '').trim();
      books.push({
        external_id: /^\d{1,20}$/.test(id) ? id : undefined,
        title,
        author: (row['Author'] ?? '').trim(),
        additional_authors: (row['Additional Authors'] ?? '').trim() || undefined,
        isbns,
        rating,
        read_at: parseGoodreadsDate(row['Date Read'] ?? ''),
        shelf,
      });
    }
    return { books, skippedOtherShelves, skippedInvalid };
  },
};
