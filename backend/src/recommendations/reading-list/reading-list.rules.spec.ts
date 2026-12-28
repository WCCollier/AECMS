import { applyImportRating, cleanIdentifiers, cleanText, mergeCollidingRows, toDate } from './reading-list.rules';
import { normalizeReadingListMode } from './reading-list.constants';
import { titleAuthorHash } from './reading-list.service';
import vectors from '../identity/golden-vectors.json';

const row = (o: Partial<Parameters<typeof mergeCollidingRows>[0]> = {}) => ({
  rating: null as number | null, rating_source: null as string | null, read_at: null as Date | null, source: 'goodreads', match_method: 'identifier' as string | null,
  created_at: new Date('2026-01-01'), updated_at: new Date('2026-01-01'), ...o,
});

describe('import rating rule (PRD 17, 9.1)', () => {
  it('fills a null rating with an import rating', () => {
    expect(applyImportRating({ rating: null, rating_source: null }, 4, false)).toMatchObject({ rating: 4, rating_source: 'import', changed: true });
  });
  it('replaces an import rating but keeps a manual one', () => {
    expect(applyImportRating({ rating: 3, rating_source: 'import' }, 5, false)).toMatchObject({ rating: 5, changed: true });
    expect(applyImportRating({ rating: 3, rating_source: 'manual' }, 5, false)).toMatchObject({ rating: 3, rating_source: 'manual', changed: false });
  });
  it('a blank or zero import rating never clears anything', () => {
    for (const incoming of [0, null, undefined]) {
      expect(applyImportRating({ rating: 4, rating_source: 'manual' }, incoming as any, true)).toMatchObject({ rating: 4, rating_source: 'manual', changed: false });
      expect(applyImportRating({ rating: 4, rating_source: 'import' }, incoming as any, true)).toMatchObject({ rating: 4, changed: false });
    }
  });
  it('replace_edited_ratings overwrites a manual rating and says so', () => {
    expect(applyImportRating({ rating: 2, rating_source: 'manual' }, 5, true)).toEqual({ rating: 5, rating_source: 'import', changed: true, replacedManual: true });
    expect(applyImportRating({ rating: 5, rating_source: 'manual' }, 5, true).changed).toBe(false);
  });
  it('identical data is unchanged', () => {
    expect(applyImportRating({ rating: 5, rating_source: 'import' }, 5, false).changed).toBe(false);
  });
});

describe('collision merge rule (9.1 step 3)', () => {
  it('a manual rating beats an import rating', () => {
    expect(mergeCollidingRows(row({ rating: 5, rating_source: 'import' }), row({ rating: 2, rating_source: 'manual' }))).toMatchObject({ rating: 2, rating_source: 'manual' });
  });
  it('two manual ratings: the later updated_at wins', () => {
    const r = mergeCollidingRows(row({ rating: 5, rating_source: 'manual', updated_at: new Date('2026-02-01') }), row({ rating: 1, rating_source: 'manual', updated_at: new Date('2026-03-01') }));
    expect(r).toMatchObject({ rating: 1, rating_source: 'manual' });
  });
  it('neither manual: the higher rating wins, null loses', () => {
    expect(mergeCollidingRows(row({ rating: 3, rating_source: 'import' }), row({ rating: 4, rating_source: 'import' })).rating).toBe(4);
    expect(mergeCollidingRows(row(), row({ rating: 2, rating_source: 'import' }))).toMatchObject({ rating: 2, rating_source: 'import' });
    expect(mergeCollidingRows(row(), row())).toMatchObject({ rating: null, rating_source: null });
  });
  it('takes the later read_at and the older row provenance', () => {
    const r = mergeCollidingRows(
      row({ read_at: new Date('2023-01-01'), source: 'manual', match_method: 'manual', created_at: new Date('2026-05-01') }),
      row({ read_at: new Date('2024-06-01'), source: 'goodreads', match_method: 'identifier', created_at: new Date('2026-02-01') }),
    );
    expect(r.read_at?.toISOString().slice(0, 10)).toBe('2024-06-01');
    expect(r).toMatchObject({ source: 'goodreads', match_method: 'identifier' });
  });
});

describe('input cleaning', () => {
  it('toDate accepts only real calendar days', () => {
    expect(toDate('2023-05-14')?.toISOString().slice(0, 10)).toBe('2023-05-14');
    expect(toDate('2023-02-31')).toBeNull();
    expect(toDate('')).toBeNull();
  });
  it('strips control characters and clamps', () => {
    expect(cleanText('a\u0000b\nc\u0085d', 10)).toBe('a b c d');
    expect(cleanText('x'.repeat(500), 300)).toHaveLength(300);
  });
  it('identifiers: at most 8 entries of at most 20 characters', () => {
    expect(cleanIdentifiers(undefined)).toBeNull();
    expect(cleanIdentifiers({ isbn: ['9780756404741'] })).toEqual({ isbn: ['9780756404741'] });
    expect(cleanIdentifiers({ isbn: Array.from({ length: 9 }, (_, i) => `97800000000${i}`) })).toBe('invalid');
    expect(cleanIdentifiers({ isbn: ['x'.repeat(21)] })).toBe('invalid');
    expect(cleanIdentifiers([])).toBe('invalid');
    expect(cleanIdentifiers({ 'Bad Key': ['1'] })).toBe('invalid');
  });
});

describe('kill switch value', () => {
  it.each([['on', 'on'], ['owner', 'owner'], [' OWNER ', 'owner'], ['off', 'off'], ['', 'off'], ['yes', 'off'], [undefined, 'off'], [null, 'off']])('%j -> %s', (raw, mode) => {
    expect(normalizeReadingListMode(raw)).toBe(mode);
  });
});

describe('titleAuthorHash golden vectors (shared with the browser copy)', () => {
  it.each(vectors.titleAuthorHash as [string, string, string][])('titleAuthorHash(%j, %j)', (title, author, hex) => {
    expect(titleAuthorHash(title, author)).toBe(hex);
  });
});
