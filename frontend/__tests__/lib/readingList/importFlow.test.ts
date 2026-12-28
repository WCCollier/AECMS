/** @jest-environment node */
import { buildMatcher, type MatchIndex } from '@/lib/readingList/matcher';
import { collapseRereads, countEditedRatingChanges, matchAll, prepareImport, summarize, type Matched } from '@/lib/readingList/importFlow';
import { csvField, readingListCsv } from '@/lib/readingList/exportCsv';
import { authorKey, normTitle } from '@/lib/readingList/normalize';
import type { ImportedBook } from '@/lib/readingList/adapters/types';
import type { ListItem } from '@/lib/readingList/api';

const b = (uid: string, title: string, author: string, isbn: string[] = []) => ({ uid, slug: uid, tk: normTitle(title), ak: authorKey(author), isbn, asin: [], gr: [], alias: [] });
const index: MatchIndex = { etag: 'e', wave: 1, books: [b('u1', 'Alpha', 'Ann One', ['9780756404741']), b('u2', 'Beta Reader Tales Of Old', 'Bob Two')] };
const book = (title: string, author: string, over: Partial<ImportedBook> = {}): ImportedBook => ({ title, author, isbns: [], rating: 4, shelf: 'read', ...over });

describe('import preparation', () => {
  const matcher = buildMatcher(index);
  it('uploads matched rows only; unmatched and dismissed stay local (never in the matched upload)', async () => {
    const rows = await matchAll([book('Alpha', 'Ann One', { external_id: '1' }), book('Obscure', 'Nobody', { external_id: '77', review: 'x' } as any), book('Beta Reader Tales Of Old Times', 'Bob Two')], matcher);
    const summary = summarize(rows);
    expect(summary).toEqual({ matched: 1, needsReview: 1, notInGraph: 1 });
    rows[2].decision = 'none';
    const prepared = await prepareImport(rows, { source: 'goodreads' });
    expect(prepared.matched.map((m) => [m.node_id, m.match_state, m.match_method])).toEqual([['u1', 'matched', 'title_author']]);
    expect(prepared.unmatched.map((u) => [u.record.source_key, u.record.match_state])).toEqual([['gr:77', 'unmatched'], [expect.stringMatching(/^tk:[0-9a-f]{64}$/), 'dismissed']]);
    for (const m of prepared.matched) expect(Object.keys(m)).not.toEqual(expect.arrayContaining(['title']));
    expect(JSON.stringify(prepared.matched)).not.toMatch(/Obscure|Nobody/);
  });
  it('a confirmed fuzzy row becomes matched/fuzzy_confirmed; replaces_source_key is sent only for those', async () => {
    const rows = await matchAll([book('Beta Reader Tales Of Old Times', 'Bob Two')], matcher);
    rows[0].decision = { uid: 'u2' };
    const prepared = await prepareImport(rows, { source: 'goodreads', replacesKeys: new Map([[rows[0], 'tk:' + 'a'.repeat(64)]]) });
    expect(prepared.matched[0]).toMatchObject({ node_id: 'u2', match_method: 'fuzzy_confirmed', replaces_source_key: 'tk:' + 'a'.repeat(64) });
  });
  it('re-reads collapse: the later read_at wins', () => {
    expect(collapseRereads([{ key: 'k', rating: 3, read_at: '2020-01-01' }, { key: 'k', rating: 5, read_at: '2022-01-01' }, { key: 'k', rating: 1, read_at: '2021-01-01' }])).toEqual([{ key: 'k', rating: 5, read_at: '2022-01-01' }]);
  });
  it('matching in idle slices reports progress and keeps order', async () => {
    const many = Array.from({ length: 600 }, (_, i) => book(`T${i}`, 'X'));
    const progress: number[] = [];
    const rows = await matchAll(many, matcher, (d) => progress.push(d), 250);
    expect(rows).toHaveLength(600);
    expect(progress).toEqual([250, 500, 600]);
    expect(rows[599].book.title).toBe('T599');
  });
  it('counts the hand-set ratings a replace would change', () => {
    const existing = [
      { node: { id: 'u1' }, rating: 5, rating_source: 'manual' },
      { node: { id: 'u2' }, rating: 3, rating_source: 'import' },
      { node: { id: 'u3' }, rating: 2, rating_source: 'manual' },
    ] as ListItem[];
    const items = [
      { node_id: 'u1', rating: 4, match_state: 'matched', source: 'goodreads' },
      { node_id: 'u2', rating: 1, match_state: 'matched', source: 'goodreads' },
      { node_id: 'u3', rating: 2, match_state: 'matched', source: 'goodreads' },
    ] as any;
    expect(countEditedRatingChanges(existing, items)).toBe(1);
  });
});

describe('export (formula-injection guard)', () => {
  it('prefixes formula-looking cells and quotes fields', () => {
    expect(csvField('=1+1')).toBe("'=1+1");
    expect(csvField('@cmd')).toBe("'@cmd");
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField(null)).toBe('');
  });
  it('writes a header and one row per item', () => {
    const csv = readingListCsv([{ node: { id: 'u', slug: 's', name: '=HYPERLINK("x")', author: 'A, B', status: 'archived', archived_in_wave: 5 }, rating: 4, read_at: '2023-01-02', source: 'goodreads' } as any]);
    expect(csv.split('\r\n')[0]).toBe('Title,Author,My Rating,Date Read,Source,Status');
    expect(csv).toContain(`"'=HYPERLINK(""x"")","A, B",4,2023-01-02,goodreads,Removed in wave 5`);
  });
});
