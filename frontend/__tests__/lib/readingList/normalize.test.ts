/** @jest-environment node */
import * as fs from 'fs';
import * as path from 'path';
import vectors from '@/lib/readingList/__fixtures__/golden-vectors.json';
import { authorKey, isbnTo13, matchKey, normAuthor, normalizeIdentifier, normTitle } from '@/lib/readingList/normalize';
import { titleAuthorHash } from '@/lib/readingList/keys';


describe('normalizer golden vectors (shared with the backend suite)', () => {
  it.each(vectors.normTitle)('normTitle(%j) = %j', (input, expected) => expect(normTitle(input as string)).toBe(expected));
  it.each(vectors.normAuthor)('normAuthor(%j) = %j', (input, expected) => expect(normAuthor(input as string)).toBe(expected));
  it.each(vectors.authorKey)('authorKey(%j) = %j', (input, expected) => expect(authorKey(input as string)).toBe(expected));
  it.each(vectors.matchKey as [string, string, string | null, string][])('matchKey(%s, %j, %j)', (k, n, a, e) => expect(matchKey(k, n, a)).toBe(e));
  it.each(vectors.isbnTo13 as [string, string | null][])('isbnTo13(%j) = %j', (i, e) => expect(isbnTo13(i)).toBe(e));
  it.each(vectors.normalizeIdentifier as [string, string, unknown][])('normalizeIdentifier(%s, %j)', (k, v, e) => expect(normalizeIdentifier(k, v)).toEqual(e));
  it.each(vectors.titleAuthorHash as [string, string, string][])('titleAuthorHash(%j, %j) equals the backend value', async (t, a, hex) => expect(await titleAuthorHash(t, a)).toBe(hex));
});

describe('series suffixes (pre-flight 9.0 against the real Goodreads export)', () => {
  it.each([
    ['Dragons of Ash (Ashfall, #3)', 'dragons of ash'], // "(Series, #3)"
    ['After Moses (After Moses #1)', 'after moses'], // "(Series #1)", no comma (real export)
    ['The Healing Stone (The Shadows of Time Book 1)', 'healing stone'], // "(Series Book 1)", Book N instead of #N (real export)
  ])('strips %j', (title, key) => expect(normTitle(title)).toBe(key));
  it.each([
    ['Dragons of Ash (A Novel)', 'dragons of ash a novel'],
    ['Dragons of Ash (Illustrated Edition)', 'dragons of ash illustrated edition'],
    ['Dragons of Ash (Book Club Edition)', 'dragons of ash book club edition'],
    ['The Book of Ash (Annotated)', 'book of ash annotated'],
  ])('keeps the legitimate subtitle in %j', (title, key) => expect(normTitle(title)).toBe(key));
});

describe('the browser copy stays identical to the backend copy (CI diff, PRD 17, 12.3)', () => {
  const backend = path.join(__dirname, '../../../../backend/src/recommendations/identity');
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s+/g, ' ').trim();

  it('golden-vectors.json is byte-identical in both packages', () => {
    expect(fs.readFileSync(path.join(__dirname, '../../../lib/readingList/__fixtures__/golden-vectors.json'), 'utf8')).toBe(fs.readFileSync(path.join(backend, 'golden-vectors.json'), 'utf8'));
  });
  it('normalize.ts is identical apart from comments and whitespace', () => {
    const fe = fs.readFileSync(path.join(__dirname, '../../../lib/readingList/normalize.ts'), 'utf8');
    const be = fs.readFileSync(path.join(backend, 'normalize.ts'), 'utf8');
    expect(strip(fe)).toBe(strip(be));
  });
});
