import MarkdownIt from 'markdown-it';

/**
 * Markdown from an agent into the TipTap JSON the editor stores, so a bot-written draft
 * opens and edits normally. Raw HTML is switched off (kept as plain text), links are limited
 * to safe schemes, and only nodes the editor already has are produced.
 */
type Mark = { type: string; attrs?: Record<string, unknown> };
type Node = { type: string; attrs?: Record<string, unknown>; content?: Node[]; text?: string; marks?: Mark[] };

const md = new MarkdownIt({ html: false, linkify: false, typographer: false });

const SAFE_LINK = /^(https?:|mailto:|\/(?!\/)|#)/i;
const SAFE_IMAGE = /^(https?:|\/(?!\/))/i;

function inlineNodes(tokens: any[], base: Mark[] = []): Node[] {
  const out: Node[] = [];
  const marks = [...base];
  const push = (n: Node) => out.push(n);
  for (const t of tokens) {
    switch (t.type) {
      case 'text': if (t.content) push({ type: 'text', text: t.content, ...(marks.length ? { marks: [...marks] } : {}) }); break;
      case 'code_inline': push({ type: 'text', text: t.content, marks: [...marks, { type: 'code' }] }); break;
      case 'softbreak': push({ type: 'text', text: ' ', ...(marks.length ? { marks: [...marks] } : {}) }); break;
      case 'hardbreak': push({ type: 'hardBreak' }); break;
      case 'strong_open': marks.push({ type: 'bold' }); break;
      case 'em_open': marks.push({ type: 'italic' }); break;
      case 's_open': marks.push({ type: 'strike' }); break;
      case 'strong_close': case 'em_close': case 's_close': case 'link_close': marks.pop(); break;
      case 'link_open': {
        const href = t.attrGet('href') ?? '';
        // An unsafe link keeps its text but gets no mark; pop() on close removes a placeholder.
        marks.push(SAFE_LINK.test(href) ? { type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer nofollow' } } : { type: '_none' });
        break;
      }
      case 'image': {
        const src = t.attrGet('src') ?? '';
        if (SAFE_IMAGE.test(src)) push({ type: 'image', attrs: { src, alt: t.content || null } });
        else if (t.content) push({ type: 'text', text: t.content });
        break;
      }
      default: if (t.content) push({ type: 'text', text: t.content });
    }
  }
  return out.map((n) => (n.marks ? { ...n, marks: n.marks.filter((m) => m.type !== '_none') } : n)).map((n) => (n.marks?.length === 0 ? { type: n.type, text: n.text } : n));
}

/** Images are block nodes in the editor: lift them out of their paragraph. */
function paragraphs(inline: Node[]): Node[] {
  const out: Node[] = [];
  let run: Node[] = [];
  const flush = () => { if (run.length) out.push({ type: 'paragraph', content: run }); run = []; };
  for (const n of inline) {
    if (n.type === 'image') { flush(); out.push(n); } else run.push(n);
  }
  flush();
  return out;
}

function blocks(tokens: any[], start = 0, end = tokens.length): Node[] {
  const out: Node[] = [];
  let i = start;
  const closeOf = (open: number) => {
    let depth = 0;
    for (let j = open; j < end; j++) {
      depth += tokens[j].nesting;
      if (depth === 0) return j;
    }
    return end - 1;
  };
  while (i < end) {
    const t = tokens[i];
    switch (t.type) {
      case 'heading_open': {
        const level = Math.min(3, Number(t.tag.slice(1)) || 1);
        out.push({ type: 'heading', attrs: { level }, content: inlineNodes(tokens[i + 1].children ?? []) });
        i = closeOf(i) + 1; break;
      }
      case 'paragraph_open':
        out.push(...paragraphs(inlineNodes(tokens[i + 1].children ?? [])));
        i = closeOf(i) + 1; break;
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const close = closeOf(i);
        const items: Node[] = [];
        for (let j = i + 1; j < close; j = closeOf(j) + 1) {
          if (tokens[j].type === 'list_item_open') {
            const inner = blocks(tokens, j + 1, closeOf(j));
            items.push({ type: 'listItem', content: inner.length ? inner : [{ type: 'paragraph' }] });
          }
        }
        out.push({ type: t.type === 'bullet_list_open' ? 'bulletList' : 'orderedList', content: items });
        i = close + 1; break;
      }
      case 'blockquote_open': {
        const close = closeOf(i);
        out.push({ type: 'blockquote', content: blocks(tokens, i + 1, close) });
        i = close + 1; break;
      }
      case 'fence': case 'code_block':
        out.push({ type: 'codeBlock', ...(t.info ? { attrs: { language: String(t.info).trim().split(/\s+/)[0] } } : {}), content: t.content ? [{ type: 'text', text: t.content.replace(/\n$/, '') }] : [] });
        i++; break;
      case 'hr': out.push({ type: 'horizontalRule' }); i++; break;
      default: i++; // html_block and anything else is dropped
    }
  }
  return out;
}

/** The stored form: a TipTap document as a JSON string. */
export function markdownToTiptapJson(markdown: string): string {
  const content = blocks(md.parse(markdown, {}));
  return JSON.stringify({ type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] });
}
