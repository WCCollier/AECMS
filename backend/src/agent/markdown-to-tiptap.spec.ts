import { markdownToTiptapJson } from './markdown-to-tiptap';
import { tiptapToMarkdown } from './content-text';

const doc = (md: string) => JSON.parse(markdownToTiptapJson(md));
const types = (n: any): string[] => [n.type, ...(n.content ?? []).flatMap(types)];

describe('Markdown to TipTap', () => {
  it('round-trips ordinary writing', () => {
    const md = '## Heading\n\nSome **bold** and *italic* text with a [link](https://example.com).\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n---';
    expect(tiptapToMarkdown(doc(md))).toBe(md);
  });

  it('produces only nodes the editor has', () => {
    const allowed = new Set(['doc', 'paragraph', 'heading', 'text', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'codeBlock', 'horizontalRule', 'hardBreak', 'image']);
    const d = doc('# T\n\ntext\n\n```js\ncode\n```\n\n- a\n  - nested\n\n![alt](https://x.test/i.png)');
    expect(types(d).filter((t) => !allowed.has(t))).toEqual([]);
  });

  it('keeps a heading level the editor supports', () => {
    expect(doc('##### deep').content[0].attrs.level).toBe(3);
  });

  it('nests lists', () => {
    const d = doc('- a\n  - b');
    expect(types(d)).toEqual(expect.arrayContaining(['bulletList', 'listItem']));
    expect(types(d).filter((t) => t === 'bulletList')).toHaveLength(2);
  });

  it('does not make a link of an unsafe address, but keeps the text', () => {
    const json = markdownToTiptapJson('[click](javascript:alert(1)) and [ok](https://a.test)');
    const hrefs = [...json.matchAll(/"href":"([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(['https://a.test']); // the unsafe address is inert text, not a link
    expect(json).toContain('click');
  });

  it('treats raw HTML as text, never as markup or nodes', () => {
    const d = doc('<script>alert(1)</script>\n\nhi <b>there</b>');
    expect(types(d).every((t) => ['doc', 'paragraph', 'text'].includes(t))).toBe(true);
  });

  it('lifts images out of paragraphs and refuses unsafe sources', () => {
    const d = doc('before ![a](https://x.test/p.png) after ![b](javascript:x)');
    expect(d.content.map((n: any) => n.type)).toEqual(['paragraph', 'image', 'paragraph']);
    expect(types(doc('![b](data:text/html;base64,AA)'))).not.toContain('image');
    expect(types(doc('![c](//evil.test/x.png)'))).not.toContain('image');
  });

  it('gives an empty document a paragraph', () => {
    expect(doc('').content).toEqual([{ type: 'paragraph' }]);
  });
});
