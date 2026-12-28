/** @jest-environment node */
import { buildMatcher, tokenSimilarity, titlePrefixKey, type MatchIndex, type MatchIndexBook } from '@/lib/readingList/matcher';
import { unmatchedKey } from '@/lib/readingList/keys';
import type { ImportedBook } from '@/lib/readingList/adapters/types';
import { authorKey, normTitle } from '@/lib/readingList/normalize';

const book = (uid: string, title: string, author: string, over: Partial<MatchIndexBook> = {}): MatchIndexBook => ({
  uid, slug: uid, tk: normTitle(title), ak: authorKey(author), isbn: [], asin: [], gr: [], alias: [], ...over,
});
const index = (books: MatchIndexBook[]): MatchIndex => ({ etag: 'e', wave: 1, books });
const imp = (title: string, author: string, over: Partial<ImportedBook> = {}): ImportedBook => ({ title, author, isbns: [], rating: 4, shelf: 'read', ...over });

describe('matching cascade (PRD 17, 9.7)', () => {
  const m = buildMatcher(index([
    book('u1', 'Dragons of Ash', 'John Smith', { isbn: ['9780756404741'], gr: ['555'], asin: ['B00ABC1234'] }),
    book('u2', 'The Second Book', 'Jane Roe', { alias: ['2nd Book'.toLowerCase()] }),
    book('u3', 'Twin', 'Sam Poe'),
    book('u4', 'Twin', 'Sam Poe'), // same title/author twice: ambiguous
    book('u5', 'Shared Id A', 'Al One', { isbn: ['9780000000002'] }),
    book('u6', 'Shared Id B', 'Bo Two', { isbn: ['9780000000002'] }),
    book('u7', 'Echoes of the Deep Ocean', 'Lee Kay'),
  ]));

  it('1. exact identifier first: ISBN, ASIN, Goodreads id; a different title still matches', () => {
    expect(m.match(imp('Totally Different', 'Nobody', { isbns: ['9780756404741'] }))).toEqual({ kind: 'matched', uid: 'u1', method: 'identifier' });
    expect(m.match(imp('X', 'Y', { asin: 'b00abc1234' }))).toEqual({ kind: 'matched', uid: 'u1', method: 'identifier' });
    expect(m.match(imp('X', 'Y', { external_id: '555' }))).toEqual({ kind: 'matched', uid: 'u1', method: 'identifier' });
  });
  it('an identifier shared by two nodes is ambiguous and goes to the confirm drawer', () => {
    const r = m.match(imp('Whatever', 'Anyone', { isbns: ['9780000000002'] }));
    expect(r.kind).toBe('ambiguous');
    expect((r as any).candidates.map((c: any) => c.uid).sort()).toEqual(['u5', 'u6']);
  });
  it('2. exact normalized (title, author), series suffix and article ignored, aliases included', () => {
    expect(m.match(imp('Dragons of Ash (Ashfall, #3)', 'Smith, John'))).toEqual({ kind: 'matched', uid: 'u1', method: 'title_author' });
    expect(m.match(imp('Second Book', 'Jane Roe'))).toEqual({ kind: 'matched', uid: 'u2', method: 'title_author' });
    expect(m.match(imp('2nd Book', 'Jane Roe'))).toEqual({ kind: 'matched', uid: 'u2', method: 'title_author' }); // title_alias
  });
  it('a secondary author can carry the match', () => {
    expect(m.match(imp('The Second Book', 'Someone Else', { additional_authors: 'Jane Roe' }))).toEqual({ kind: 'matched', uid: 'u2', method: 'title_author' });
  });
  it('two nodes with one (title, author) key are ambiguous', () => {
    expect(m.match(imp('Twin', 'Sam Poe')).kind).toBe('ambiguous');
  });
  it('same title with a different author is not a match (the author is part of the key)', () => {
    expect(m.match(imp('Dragons of Ash', 'Someone Else')).kind).toBe('unmatched');
  });
  it('3. fuzzy is review-only and needs a shared author key', () => {
    const r = m.match(imp('Dragons of Ash!!', 'John Smith'));
    expect(r.kind).toBe('matched'); // punctuation normalizes away
    const f = m.match(imp('Echoes of the Deep Ocean Tales', 'Lee Kay'));
    expect(f.kind).toBe('fuzzy');
    expect((f as any).candidates[0]).toMatchObject({ uid: 'u7' });
    expect((f as any).candidates[0].score).toBeGreaterThanOrEqual(0.8);
    expect(m.match(imp('Echoes of the Deep Ocean Tales', 'Other Person')).kind).toBe('unmatched'); // similar title, different author
  });
  it('fuzzy also matches the part before a colon or dash', () => {
    expect(m.match(imp('Dragons of Ash: The Complete Ashfall Saga', 'John Smith')).kind).toBe('fuzzy');
    expect(m.match(imp('Dragons of Ash - A Novel of Fire', 'John Smith')).kind).toBe('fuzzy');
    expect(titlePrefixKey('Dragons of Ash: The Saga')).toBe('dragons of ash');
  });
  it('4. otherwise unmatched; nothing is ever written to global state by matching', () => {
    const before = JSON.stringify(m.index);
    expect(m.match(imp('Nothing Like It', 'Ghost Writer')).kind).toBe('unmatched');
    expect(JSON.stringify(m.index)).toBe(before);
  });
  it('token similarity', () => {
    expect(tokenSimilarity('a b c', 'a b c')).toBe(1);
    expect(tokenSimilarity('a b c d', 'a b')).toBe(0.5);
    expect(tokenSimilarity('', 'a')).toBe(0);
  });
});

describe('unmatched keys', () => {
  it('uses gr:<id> when the export has a Book Id, else tk:<sha256>', async () => {
    expect(await unmatchedKey({ title: 'T', author: 'A', external_id: '98765' })).toBe('gr:98765');
    expect(await unmatchedKey({ title: 'T', author: 'A' })).toMatch(/^tk:[0-9a-f]{64}$/);
    expect(await unmatchedKey({ title: 'T', author: 'A', external_id: 'abc' })).toMatch(/^tk:/);
  });
});
