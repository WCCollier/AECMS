import { contentToText, tiptapToMarkdown } from './content-text';
import { buildCustomerServer } from './customer-tools';

const doc = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'a ' }, { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'https://x.test' } }] }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }] },
    { type: 'xEmbed', attrs: {} },
  ],
};

describe('content to Markdown', () => {
  it('converts TipTap JSON, keeping widgets as placeholders', () => {
    expect(tiptapToMarkdown(doc)).toBe('## Title\n\na [link](https://x.test)\n\n- one\n\n[xEmbed]');
  });

  it('finds documents inside a page layout', () => {
    const page = JSON.stringify({ sections: [{ zones: [{ widgets: [{ content: doc }] }] }] });
    expect(contentToText(page)).toContain('## Title');
  });

  it('passes through HTML or Markdown, and truncates long text', () => {
    expect(contentToText('<p>hi</p>')).toBe('<p>hi</p>');
    expect(contentToText('x'.repeat(50), 10)).toBe('xxxxxxxxxx\n\n[truncated]');
    expect(contentToText(null)).toBe('');
  });
});

describe('customer tools follow the token', () => {
  const tools = (caps: string[]) =>
    Object.keys((buildCustomerServer({ id: 'u', session_type: 'customer', agent_token_id: 't', agent_caps: caps }, { config: { get: () => 'http://x' } } as any) as any)._registeredTools).sort();

  it('always offers the read tools', () => {
    expect(tools([])).toEqual(['list_comments', 'read_article', 'read_page', 'read_product', 'search_content']);
  });

  it('offers a write tool only when the token holds its capability', () => {
    expect(tools(['comment.article'])).toContain('post_comment');
    expect(tools(['comment.article'])).not.toContain('post_review');
    expect(tools(['review.product'])).toContain('post_review');
    expect(tools(['comment.edit.own'])).toContain('edit_comment');
    expect(tools([])).not.toContain('edit_comment');
  });
});
