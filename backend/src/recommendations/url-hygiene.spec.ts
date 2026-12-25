import { sanitizePlainText, validateAndNormalizeReferenceUrl, normalizeUrlForCompare } from './url-hygiene';

describe('sanitizePlainText', () => {
  it('strips tags and control characters, collapses whitespace, trims', () => {
    expect(sanitizePlainText('  <b>Hello</b>\u0000   \n\tWorld <script>x</script> ', 100)).toBe('Hello World x');
  });
  it('enforces the max length', () => {
    expect(sanitizePlainText('abcdefghij', 4)).toBe('abcd');
  });
  it('returns empty when only markup is given', () => {
    expect(sanitizePlainText('<img src=x onerror=alert(1)>', 50)).toBe('');
  });
});

const ok = (u: string) => validateAndNormalizeReferenceUrl(u);
const bad = (u: string) => {
  const r = ok(u);
  expect(r.ok).toBe(false);
  return (r as any).error as string;
};

describe('validateAndNormalizeReferenceUrl — accepts', () => {
  it('accepts a normal https URL', () => {
    const r = ok('https://blog.example.com/review/dune');
    expect(r).toEqual({ ok: true, url: 'https://blog.example.com/review/dune', normalizedUrl: 'https://blog.example.com/review/dune' });
  });
  it('trims surrounding whitespace', () => {
    expect(ok('  https://example.com/a  ').ok).toBe(true);
  });
  it('accepts public IPv4 literals', () => {
    expect(ok('https://8.8.8.8/x').ok).toBe(true);
    expect(ok('https://172.32.0.1/x').ok).toBe(true);
    expect(ok('https://100.128.0.1/x').ok).toBe(true);
  });
});

describe('validateAndNormalizeReferenceUrl — rejects', () => {
  it.each([
    'http://example.com/a',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'file:///etc/passwd',
    'ftp://example.com/a',
    'not a url',
    '',
  ])('non-https or invalid: %s', (u) => {
    bad(u);
  });

  it('embedded credentials', () => {
    expect(bad('https://user:pw@example.com/')).toMatch(/credentials/);
    bad('https://user@example.com/');
  });

  it.each([
    'https://localhost/a',
    'https://foo.localhost/a',
    'https://printer.local/a',
    'https://db.internal/a',
    'https://intranet/a',
    'https://localhost./a',
  ])('private hostnames: %s', (u) => expect(bad(u)).toMatch(/private/));

  it.each([
    'https://127.0.0.1/',
    'https://127.5.5.5/',
    'https://10.0.0.1/',
    'https://172.16.0.1/',
    'https://172.31.255.255/',
    'https://192.168.1.1/',
    'https://169.254.169.254/latest/meta-data',
    'https://0.0.0.0/',
    'https://100.64.0.1/',
    'https://100.127.255.255/',
    'https://224.0.0.1/',
    'https://240.0.0.1/',
    'https://255.255.255.255/',
  ])('private IPv4: %s', (u) => expect(bad(u)).toMatch(/private/));

  it.each(['https://2130706433/', 'https://0x7f000001/', 'https://0177.0.0.1/', 'https://127.1/', 'https://example.0x10/'])(
    'integer/hex/octal IP spellings: %s',
    (u) => {
      bad(u);
    },
  );

  it.each([
    'https://[::1]/',
    'https://[::]/',
    'https://[fc00::1]/',
    'https://[fd12:3456::1]/',
    'https://[fe80::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:10.0.0.1]/',
  ])('private IPv6: %s', (u) => expect(bad(u)).toMatch(/private/));

  it.each([
    'https://bit.ly/abc',
    'https://tinyurl.com/abc',
    'https://t.co/abc',
    'https://goo.gl/abc',
    'https://ow.ly/abc',
    'https://is.gd/abc',
    'https://rb.gy/abc',
    'https://shorturl.at/abc',
    'https://buff.ly/abc',
    'https://cutt.ly/abc',
    'https://www.bit.ly/abc',
  ])('URL shorteners: %s', (u) => expect(bad(u)).toMatch(/shortener/));

  it('does not treat lookalike domains as shorteners', () => {
    expect(ok('https://habit.ly/abc').ok).toBe(true);
    expect(ok('https://not-t.co.example.com/abc').ok).toBe(true);
  });
});

describe('validateAndNormalizeReferenceUrl — normalization', () => {
  const norm = (u: string) => (ok(u) as any).normalizedUrl as string;
  it('lowercases the host and drops :443', () => {
    expect(norm('https://Blog.EXAMPLE.com:443/Path')).toBe('https://blog.example.com/Path');
  });
  it('keeps non-default ports', () => {
    expect(norm('https://example.com:8443/a')).toBe('https://example.com:8443/a');
  });
  it('drops the fragment', () => {
    expect(norm('https://example.com/a#section')).toBe('https://example.com/a');
  });
  it('drops tracking params and sorts the rest', () => {
    expect(norm('https://example.com/a?z=1&utm_source=x&b=2&fbclid=q&gclid=g&ref=r&UTM_Medium=m&a=0')).toBe('https://example.com/a?a=0&b=2&z=1');
  });
  it('removes a trailing slash on non-root paths only', () => {
    expect(norm('https://example.com/a/b/')).toBe('https://example.com/a/b');
    expect(norm('https://example.com/')).toBe('https://example.com/');
    expect(norm('https://example.com')).toBe('https://example.com/');
  });
  it('makes equivalent links identical', () => {
    expect(norm('https://Example.com/a/?utm_source=t&x=1#top')).toBe(norm('https://example.com:443/a?x=1'));
  });
  it('preserves the original url as given (parsed)', () => {
    expect((ok('https://example.com/a?utm_source=t') as any).url).toBe('https://example.com/a?utm_source=t');
  });
});

describe('normalizeUrlForCompare', () => {
  it('normalizes graph URLs and tolerates junk', () => {
    expect(normalizeUrlForCompare('https://Example.com/a/?utm_x=1')).toBe('https://example.com/a');
    expect(normalizeUrlForCompare('http://example.com/a')).toBeNull();
    expect(normalizeUrlForCompare('')).toBeNull();
    expect(normalizeUrlForCompare(undefined)).toBeNull();
    expect(normalizeUrlForCompare('nope')).toBeNull();
  });
  it('still compares URLs that fail hygiene (e.g. an old shortener in the graph)', () => {
    expect(normalizeUrlForCompare('https://bit.ly/abc#x')).toBe('https://bit.ly/abc');
  });
});
