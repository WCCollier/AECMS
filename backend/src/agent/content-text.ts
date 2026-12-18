/**
 * Turns stored content into Markdown for an agent to read. Articles and pages store
 * TipTap JSON (as a string); older content may be plain HTML or Markdown, which is
 * passed through. Custom widget nodes become a short placeholder.
 */
type Node = { type?: string; text?: string; attrs?: Record<string, any>; content?: Node[]; marks?: { type: string; attrs?: Record<string, any> }[] };

function applyMarks(text: string, marks: Node['marks'] = []): string {
  let out = text;
  for (const m of marks) {
    if (m.type === 'bold') out = `**${out}**`;
    else if (m.type === 'italic') out = `*${out}*`;
    else if (m.type === 'strike') out = `~~${out}~~`;
    else if (m.type === 'code') out = `\`${out}\``;
    else if (m.type === 'link' && m.attrs?.href) out = `[${out}](${m.attrs.href})`;
  }
  return out;
}

const inline = (nodes: Node[] = []): string =>
  nodes.map((n) => (n.type === 'hardBreak' ? '\n' : n.type === 'text' ? applyMarks(n.text ?? '', n.marks) : inline(n.content))).join('');

function block(node: Node, indent = ''): string {
  switch (node.type) {
    case 'paragraph': return indent + inline(node.content);
    case 'heading': return `${'#'.repeat(Math.min(6, Math.max(1, node.attrs?.level ?? 1)))} ${inline(node.content)}`;
    case 'blockquote': return (node.content ?? []).map((c) => block(c)).join('\n\n').split('\n').map((l) => `> ${l}`).join('\n');
    case 'codeBlock': return '```\n' + inline(node.content) + '\n```';
    case 'horizontalRule': return '---';
    case 'image': return `![${node.attrs?.alt ?? ''}](${node.attrs?.src ?? ''})`;
    case 'bulletList':
    case 'orderedList':
      return (node.content ?? [])
        .map((item, i) => {
          const marker = node.type === 'bulletList' ? '- ' : `${i + 1}. `;
          const parts = (item.content ?? []).map((c) => block(c, '')).join('\n');
          return indent + marker + parts.split('\n').join('\n' + indent + '  ');
        })
        .join('\n');
    case 'doc': return (node.content ?? []).map((c) => block(c)).join('\n\n');
    default:
      // A widget or unknown node: keep any text it holds, otherwise say what it was.
      return node.content?.length ? node.content.map((c) => block(c)).join('\n\n') : `[${node.type ?? 'content'}]`;
  }
}

export function tiptapToMarkdown(doc: unknown): string {
  return block(doc as Node).trim();
}

/** Markdown for any stored content value, including page layouts that embed several documents. */
export function contentToText(stored: string | null | undefined, maxChars = 40_000): string {
  if (!stored) return '';
  let text: string;
  try {
    const parsed = JSON.parse(stored);
    const docs: string[] = [];
    collectDocs(parsed, docs);
    text = docs.length ? docs.join('\n\n') : typeof parsed === 'string' ? parsed : '';
  } catch {
    text = stored; // HTML or Markdown stored as is
  }
  return text.length > maxChars ? text.slice(0, maxChars) + '\n\n[truncated]' : text;
}

function collectDocs(value: unknown, out: string[]): void {
  if (Array.isArray(value)) return value.forEach((v) => collectDocs(v, out));
  if (value && typeof value === 'object') {
    if ((value as Node).type === 'doc') {
      const md = tiptapToMarkdown(value);
      if (md) out.push(md);
      return;
    }
    Object.values(value).forEach((v) => collectDocs(v, out));
  }
}
