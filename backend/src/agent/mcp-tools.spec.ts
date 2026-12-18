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

import { buildBackstageServer } from './backstage-tools';

describe('backstage tools follow the token and never publish or delete', () => {
  const server = (caps: string[]) =>
    buildBackstageServer({ id: 'u', session_type: 'backstage', agent_token_id: 't', agent_caps: caps }, { config: { get: () => 'http://x' } } as any) as any;
  const names = (caps: string[]) => Object.keys(server(caps)._registeredTools).sort();

  it('offers nothing without capabilities', () => {
    expect(names([])).toEqual([]);
  });

  it('offers reads plus only the writes the token holds', () => {
    expect(names(['article.create'])).toEqual(['create_article_draft', 'list_drafts', 'list_media', 'list_tags', 'read_draft']);
    expect(names(['page.edit'])).toContain('update_page_draft');
    expect(names(['page.edit'])).not.toContain('create_page_draft');
    expect(names(['product.edit.own'])).toContain('update_product_draft');
  });

  it('has no tool, and no argument, that sets status, publishes or deletes', () => {
    const all = server(['article.create', 'article.edit.own', 'page.create', 'page.edit', 'product.create', 'product.edit.own'])._registeredTools;
    for (const [name, tool] of Object.entries<any>(all)) {
      expect(name).not.toMatch(/publish|delete|remove|status/);
      const args = Object.keys(tool.inputSchema?.shape ?? {});
      expect(args).not.toEqual(expect.arrayContaining(['status']));
      expect(args).not.toEqual(expect.arrayContaining(['visibility']));
    }
  });
});
