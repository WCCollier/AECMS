import { render, screen } from '@testing-library/react';
import { Stanzas } from '@/components/sing-along/Stanzas';
import { dropTitleHeading, parseInline, parseStanzas } from '@/components/sing-along/stanzas';
import { ALL_CAROLS, loadSong } from '../../../test-support/carols';

describe('stanzas markdown', () => {
  it('parses emphasis, hard line breaks and https links', () => {
    expect(parseInline('a **b** *c* [d](https://x.test/p)')).toEqual([
      { t: 'text', text: 'a ' },
      { t: 'strong', children: [{ t: 'text', text: 'b' }] },
      { t: 'text', text: ' ' },
      { t: 'em', children: [{ t: 'text', text: 'c' }] },
      { t: 'text', text: ' ' },
      { t: 'link', href: 'https://x.test/p', children: [{ t: 'text', text: 'd' }] },
    ]);
    const blocks = parseStanzas('**1.**  \nline one  \nline two');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ t: 'paragraph' });
    expect((blocks[0] as any).children.filter((c: any) => c.t === 'br')).toHaveLength(2);
  });

  it('turns unsafe links into plain text', () => {
    expect(parseInline('[x](javascript:void)')).toEqual([{ t: 'text', text: 'x' }]);
    expect(parseInline('[x](http://plain.test)')).toEqual([{ t: 'text', text: 'x' }]);
  });

  it('parses bilingual tables and lists, and drops the duplicate title heading', () => {
    const blocks = parseStanzas('# T\n\n## Stanza 1\n\n| A | B |\n|---|---|\n| x | y |\n| z | w |\n\n- one\n- two');
    expect(dropTitleHeading(blocks).map((b) => b.t)).toEqual(['heading', 'table', 'list']);
    const table = blocks[2] as any;
    expect(table.head).toHaveLength(2);
    expect(table.rows).toHaveLength(2);
  });

  it('never emits raw HTML', () => {
    const { container } = render(<Stanzas markdown={'## H\n\n<img src=x onerror=alert(1)> <script>alert(1)</script>'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>');
  });

  it('opens external links safely', () => {
    render(<Stanzas markdown="[src](https://hymnary.org/text/x)" />);
    const a = screen.getByRole('link', { name: 'src' });
    expect(a).toHaveAttribute('target', '_blank');
    expect(a.getAttribute('rel')).toMatch(/noopener/);
  });

  it.each(ALL_CAROLS.map(([slug]) => slug))('%s: every bundled stanzas file renders', (slug) => {
    const md = loadSong(slug).lyrics_tracks.stanzasMarkdown as string;
    const { container } = render(<Stanzas markdown={md} />);
    expect(container.textContent!.length).toBeGreaterThan(200);
    expect(container.querySelector('script')).toBeNull();
    container.querySelectorAll('a').forEach((a) => expect(a.getAttribute('href')).toMatch(/^https:\/\//));
  });

  it('shows the German/English table of Silent Night', () => {
    render(<Stanzas markdown={loadSong('silent-night').lyrics_tracks.stanzasMarkdown} />);
    expect(screen.getAllByRole('table').length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText('Stille Nacht, heilige Nacht!').length).toBeGreaterThan(0);
  });
});
