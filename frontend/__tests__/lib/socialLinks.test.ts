import { buildSocialLinks, xUrl } from '@/lib/socialLinks';

describe('xUrl', () => {
  it.each([
    ['@WCCollier1', 'https://x.com/WCCollier1'],
    ['WCCollier1', 'https://x.com/WCCollier1'],
    ['https://x.com/WCCollier1', 'https://x.com/WCCollier1'],
    ['https://twitter.com/WCCollier1', 'https://twitter.com/WCCollier1'],
  ])('%s', (input, expected) => expect(xUrl(input)).toBe(expected));

  it('rejects things that are not a handle or an X address', () => {
    expect(xUrl('')).toBeNull();
    expect(xUrl('javascript:alert(1)')).toBeNull();
    expect(xUrl('https://evil.example/WCCollier1')).toBeNull();
    expect(xUrl('not a handle!')).toBeNull();
  });
});

describe('buildSocialLinks', () => {
  it('shows X and YouTube from their own settings', () => {
    expect(buildSocialLinks({ author_twitter: '@WCCollier1', author_youtube: 'https://www.youtube.com/@wccollier' })).toEqual([
      { label: 'X', url: 'https://x.com/WCCollier1' },
      { label: 'YouTube', url: 'https://www.youtube.com/@wccollier' },
    ]);
  });

  it('adds profile URLs with friendly labels, once each, https only', () => {
    const links = buildSocialLinks({
      author_twitter: '@WCCollier1',
      author_same_as: [
        'https://substack.com/@wccollier1',
        'https://x.com/WCCollier1',
        'http://insecure.example/me',
        'javascript:alert(1)',
        'https://wccollier.substack.com/',
        'https://www.goodreads.com/author/show/1',
      ].join('\n'),
    });
    expect(links.map((l) => l.label)).toEqual(['X', 'Substack', 'Substack', 'Goodreads']);
    expect(links.map((l) => l.url)).not.toContain('http://insecure.example/me');
    expect(links.filter((l) => l.url.startsWith('https://x.com')).length).toBe(1);
  });

  it('is empty when nothing is configured', () => {
    expect(buildSocialLinks({})).toEqual([]);
  });
});
