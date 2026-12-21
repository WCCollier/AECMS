import {
  isKnownNotFound, rememberNotFound, clearNotFoundCache, NOT_FOUND_TTL_MS,
} from '@/lib/notFoundCache';

describe('notFoundCache', () => {
  beforeEach(() => clearNotFoundCache());

  it('does not know a path until a 404 is remembered', () => {
    expect(isKnownNotFound('/a')).toBe(false);
    rememberNotFound('/a');
    expect(isKnownNotFound('/a')).toBe(true);
    expect(isKnownNotFound('/b')).toBe(false);
  });

  it('forgets after the TTL, so a newly created page appears quickly', () => {
    rememberNotFound('/a', 1000);
    expect(isKnownNotFound('/a', 1000 + NOT_FOUND_TTL_MS - 1)).toBe(true);
    expect(isKnownNotFound('/a', 1000 + NOT_FOUND_TTL_MS)).toBe(false);
  });

  it('stays bounded under a flood of unique paths', () => {
    for (let i = 0; i < 2000; i++) rememberNotFound(`/junk-${i}`, 5000);
    expect(isKnownNotFound('/junk-1999', 5000)).toBe(true);
    expect(isKnownNotFound('/junk-0', 5000)).toBe(false); // oldest evicted
  });
});
