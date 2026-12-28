import vectors from './golden-vectors.json';
import { authorKey, isbnTo13, matchKey, normAuthor, normalizeIdentifier, normTitle } from './normalize';

describe('normalizer golden vectors', () => {
  it.each(vectors.normTitle)('normTitle(%j) = %j', (input, expected) => {
    expect(normTitle(input as string)).toBe(expected);
  });
  it.each(vectors.normAuthor)('normAuthor(%j) = %j', (input, expected) => {
    expect(normAuthor(input as string)).toBe(expected);
  });
  it.each(vectors.authorKey)('authorKey(%j) = %j', (input, expected) => {
    expect(authorKey(input as string)).toBe(expected);
  });
  it.each(vectors.matchKey as [string, string, string | null, string][])('matchKey(%s, %j, %j) = %j', (kind, name, author, expected) => {
    expect(matchKey(kind, name, author)).toBe(expected);
  });
  it.each(vectors.isbnTo13 as [string, string | null][])('isbnTo13(%j) = %j', (input, expected) => {
    expect(isbnTo13(input)).toBe(expected);
  });
  it.each(vectors.normalizeIdentifier as [string, string, unknown][])('normalizeIdentifier(%s, %j)', (kind, value, expected) => {
    expect(normalizeIdentifier(kind, value)).toEqual(expected);
  });
});

describe('normalizer properties', () => {
  it('is idempotent', () => {
    for (const t of ['The Name of the Wind (Kingkiller, #1)', 'Café & Crème', "Don't Stop"]) {
      expect(normTitle(normTitle(t))).toBe(normTitle(t));
    }
  });
  it('truncates match keys to 400 characters', () => {
    expect(matchKey('book', 'x'.repeat(900), 'Some Author').length).toBe(400);
  });
  it('treats a missing author and an empty one alike', () => {
    expect(matchKey('book', 'T', undefined)).toBe(matchKey('book', 'T', ''));
  });
});
