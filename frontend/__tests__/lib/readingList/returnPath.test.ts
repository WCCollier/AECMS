import { safeReturnTo } from '@/lib/safeReturnTo';
import { RETURN_KEY, RETURN_TTL_MS, clearReturnPath, consumeReturnPath, peekReturnPath, setReturnPath } from '@/lib/returnPath';

describe('safeReturnTo (Patch S)', () => {
  it.each([
    ['//evil.example'],
    ['/\\evil'],
    ['javascript:alert(1)'],
    ['https://evil.example'],
    ['%2F%2Fevil'],
    ['%252F%252Fevil'],
    ['/%2F%2Fevil'],
    ['/%252F/evil'],
    ['/ok\nSet-Cookie: x=1'],
    ['/ok\tx'],
    ['/ok%0d%0aX: y'],
    ['/' + 'a'.repeat(512)], // 513 chars
    [''],
    [null],
    [undefined],
    ['relative/path'],
  ])('rejects %j', (input) => expect(safeReturnTo(input as any)).toBe('/'));

  it.each([['/ok/path?x=1#for-you'], ['/recommendations#for-you'], ['/'], ['/a/b-c_d'], ['/' + 'a'.repeat(511)]])('allows %j unchanged', (input) => expect(safeReturnTo(input)).toBe(input));
});

describe('return path storage (D8)', () => {
  beforeEach(() => localStorage.clear());
  it('stores a validated path with a 14-day TTL and consumes it once', () => {
    expect(setReturnPath('/recommendations#for-you', 1000)).toBe(true);
    expect(JSON.parse(localStorage.getItem(RETURN_KEY)!)).toEqual({ path: '/recommendations#for-you', exp: 1000 + RETURN_TTL_MS });
    expect(consumeReturnPath(2000)).toBe('/recommendations#for-you');
    expect(consumeReturnPath(2000)).toBeNull();
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
  });
  it('refuses to store an unsafe or root path', () => {
    expect(setReturnPath('//evil.example')).toBe(false);
    expect(setReturnPath('/')).toBe(false);
    expect(setReturnPath(null)).toBe(false);
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
  });
  it('expires after 14 days', () => {
    setReturnPath('/recommendations', 0);
    expect(peekReturnPath(RETURN_TTL_MS - 1)).toBe('/recommendations');
    expect(peekReturnPath(RETURN_TTL_MS)).toBeNull();
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
  });
  it('re-validates on read: a tampered value is dropped', () => {
    localStorage.setItem(RETURN_KEY, JSON.stringify({ path: '//evil.example', exp: Date.now() + 1e9 }));
    expect(consumeReturnPath()).toBeNull();
    localStorage.setItem(RETURN_KEY, 'not json');
    expect(peekReturnPath()).toBeNull();
  });
  it('clearReturnPath removes the key', () => {
    setReturnPath('/recommendations');
    clearReturnPath();
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
  });
});
