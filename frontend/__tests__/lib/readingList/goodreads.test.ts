/** @jest-environment node */
import * as fs from 'fs';
import * as path from 'path';
import { GOODREADS_HEADER, GOODREADS_OPTIONAL, GOODREADS_REQUIRED, cleanIsbnCell, goodreadsAdapter, parseGoodreadsDate } from '@/lib/readingList/adapters/goodreads';
import { detectAdapter } from '@/lib/readingList/adapters';
import { decodeCsvBuffer, toTable } from '@/lib/readingList/csv';
import { normTitle } from '@/lib/readingList/normalize';
import { buildMatcher, type MatchIndex } from '@/lib/readingList/matcher';

const FIXTURE = path.join(__dirname, '../../../lib/readingList/__fixtures__/goodreads-export.csv');
const raw = fs.readFileSync(FIXTURE);
const table = toTable(decodeCsvBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer));

describe('pre-flight 9.0: the real Goodreads export', () => {
  it('is UTF-8 without a BOM and LF line endings, with 23 columns', () => {
    expect(raw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(raw.includes(0x0d)).toBe(false);
    expect(table.headers).toHaveLength(23);
  });
  it('the header row matches the adapter verbatim, in order (Goodreads removed 8 legacy columns)', () => {
    expect(table.headers).toEqual([...GOODREADS_HEADER]);
  });
  it('contains no review text or private notes', () => {
    for (const row of table.rows) {
      expect(row['My Review']).toBe('');
      expect(row['Private Notes']).toBe('');
      expect(row['Spoiler']).toBe('');
    }
  });
  it('all 4 required and all 5 optional columns exist verbatim', () => {
    for (const h of [...GOODREADS_REQUIRED, ...GOODREADS_OPTIONAL]) expect(table.headers).toContain(h);
  });
  it('detect() accepts the real fixture, and is also true with every optional column removed', () => {
    expect(goodreadsAdapter.detect(table.headers)).toBe(true);
    expect(detectAdapter(table.headers)?.id).toBe('goodreads');
    const required = table.headers.filter((h) => !(GOODREADS_OPTIONAL as readonly string[]).includes(h));
    expect(goodreadsAdapter.detect(required)).toBe(true);
    expect(goodreadsAdapter.detect([...GOODREADS_REQUIRED])).toBe(true);
  });
  it('detect() is false for a StoryGraph-shaped header and without Exclusive Shelf (or any other required column)', () => {
    const storygraph = ['Title', 'Authors', 'Contributors', 'ISBN/UID', 'Format', 'Read Status', 'Date Added', 'Last Date Read', 'Dates Read', 'Read Count', 'Star Rating', 'Review'];
    expect(goodreadsAdapter.detect(storygraph)).toBe(false);
    expect(detectAdapter(storygraph)).toBeNull();
    for (const missing of GOODREADS_REQUIRED) expect(goodreadsAdapter.detect(table.headers.filter((h) => h !== missing))).toBe(false);
  });
  it('the ISBN cells use the raw ="..." / ="" forms, including empty ISBNs and a 979- ISBN-13 with no ISBN-10', () => {
    const rawText = raw.toString('utf8');
    expect(rawText).toContain('"=""0999571222"""');
    expect(rawText).toContain('"="""""');
    const rows = table.rows;
    expect(rows.map((r) => r['ISBN'])).toEqual(['=""', '=""', '="0999571222"']);
    expect(rows.map((r) => r['ISBN13'])).toEqual(['="9798998516306"', '=""', '="9780999571224"']);
    expect(rows[0]['ISBN13']).toMatch(/^="979/);
  });
  it('parses the real rows: ISBNs, ids, ratings (0 = unrated), the read shelf', () => {
    const { books, skippedOtherShelves, skippedInvalid } = goodreadsAdapter.parse(table.rows);
    expect([skippedOtherShelves, skippedInvalid]).toEqual([0, 0]);
    expect(books.map((b) => [b.external_id, b.isbns, b.rating, b.read_at])).toEqual([
      ['233896953', ['9798998516306'], 0, undefined],
      ['48669902', [], 0, undefined],
      ['220422829', ['9780999571224'], 0, undefined], // ISBN and ISBN13 agree: one entry
    ]);
    expect(books[0].author).toBe('Paul Scott Grill');
  });
  it('the three series-suffix shapes in the real export normalize cleanly', () => {
    const titles = table.rows.map((r) => r['Title']);
    expect(titles).toContain('After Moses (After Moses #1)');
    expect(titles).toContain('The Healing Stone (The Shadows of Time Book 1)');
    expect(titles.map(normTitle)).toEqual(['travel by star', 'after moses', 'healing stone']);
    expect(normTitle('Dragons of Ash (Ashfall, #3)')).toBe('dragons of ash');
  });
  it('the real rows match a graph that lists them under their clean titles (ISBN first, then title/author)', () => {
    const index: MatchIndex = {
      etag: 'e', wave: 1,
      books: [
        { uid: 'u1', slug: 'travel-by-star', tk: 'travel by star', ak: 'grill p', isbn: ['9798998516306'], asin: [], gr: [], alias: [] },
        { uid: 'u2', slug: 'after-moses', tk: 'after moses', ak: 'kane m', isbn: [], asin: [], gr: [], alias: [] },
        { uid: 'u3', slug: 'healing-stone', tk: 'healing stone', ak: 'newton j', isbn: [], asin: [], gr: [], alias: [] },
      ],
    };
    const m = buildMatcher(index);
    const out = goodreadsAdapter.parse(table.rows).books.map((b) => m.match(b));
    expect(out).toEqual([
      { kind: 'matched', uid: 'u1', method: 'identifier' },
      { kind: 'matched', uid: 'u2', method: 'title_author' },
      { kind: 'matched', uid: 'u3', method: 'title_author' },
    ]);
  });
});

describe('Goodreads quirks', () => {
  const rowOf = (over: Record<string, string>) => ({ Title: 'T', Author: 'A', 'My Rating': '4', 'Exclusive Shelf': 'read', ...over });
  it('ISBN cells: ="…", =\"\", bare, hyphenated, and both empty', () => {
    expect(cleanIsbnCell('="0756404746"')).toBe('0756404746');
    expect(cleanIsbnCell('=""')).toBe('');
    expect(cleanIsbnCell('0756404746')).toBe('0756404746');
    expect(cleanIsbnCell('0-7564-0474-6')).toBe('0756404746');
    const b = (over: Record<string, string>) => goodreadsAdapter.parse([rowOf(over)]).books[0];
    expect(b({ ISBN: '="0756404746"', ISBN13: '=""' }).isbns).toEqual(['9780756404741']);
    expect(b({ ISBN: '="0756404746"', ISBN13: '="9780756404741"' }).isbns).toEqual(['9780756404741']);
    expect(b({ ISBN: '=""', ISBN13: '=""' }).isbns).toEqual([]);
    expect(b({ ISBN: '="0756404747"' }).isbns).toEqual([]); // bad checksum
  });
  it('imports only the read shelf and counts the rest', () => {
    const r = goodreadsAdapter.parse([rowOf({}), rowOf({ 'Exclusive Shelf': 'to-read' }), rowOf({ 'Exclusive Shelf': 'currently-reading' }), rowOf({ Title: '  ' })]);
    expect(r.books).toHaveLength(1);
    expect(r.skippedOtherShelves).toBe(2);
    expect(r.skippedInvalid).toBe(1);
  });
  it('rating 0 is unrated; dates 2023/05/14 become ISO; blank is undefined; multiple authors are kept for a secondary match', () => {
    const b = goodreadsAdapter.parse([rowOf({ 'My Rating': '0', 'Date Read': '2023/05/14', 'Additional Authors': 'Jane Roe, Sam Poe' })]).books[0];
    expect(b.rating).toBe(0);
    expect(b.read_at).toBe('2023-05-14');
    expect(b.additional_authors).toBe('Jane Roe, Sam Poe');
    expect(parseGoodreadsDate('')).toBeUndefined();
    expect(parseGoodreadsDate('2023/02/31')).toBeUndefined();
  });
  it('works when every optional column is absent', () => {
    const b = goodreadsAdapter.parse([{ Title: 'T', Author: 'A', 'My Rating': '5', 'Exclusive Shelf': 'read' }]).books[0];
    expect(b).toMatchObject({ title: 'T', author: 'A', isbns: [], rating: 5, external_id: undefined, read_at: undefined });
  });
  it('never carries review text, notes or recommender columns into the imported book', () => {
    const b = goodreadsAdapter.parse([rowOf({ 'My Review': 'secret review', 'Private Notes': 'secret note', Spoiler: 'x', 'Recommended By': 'Bob', 'Recommended For': 'Al' })]).books[0];
    expect(JSON.stringify(b)).not.toMatch(/secret|Bob|Al\b/);
  });
  it('Windows-1252 and quoted newlines survive a full table parse', () => {
    const csv = 'Title,Author,My Rating,Exclusive Shelf,Date Read\n"Caf\u00e9\nNoir",Zo\u00eb Bront\u00eb,3,read,2020/01/02\n';
    const b = goodreadsAdapter.parse(toTable(csv).rows).books[0];
    expect(b.title).toBe('Caf\u00e9\nNoir');
    expect(b.author).toBe('Zo\u00eb Bront\u00eb');
  });
});
