import type { ReactNode } from 'react';
import { dropTitleHeading, parseStanzas, type Block, type Inline } from './stanzas';

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return n.text;
      case 'br':
        return <br key={i} />;
      case 'strong':
        return <strong key={i}>{inline(n.children)}</strong>;
      case 'em':
        return <em key={i}>{inline(n.children)}</em>;
      case 'link':
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
            {inline(n.children)}
          </a>
        );
    }
  });
}

function block(b: Block, i: number): ReactNode {
  switch (b.t) {
    case 'heading': {
      const Tag = (`h${Math.min(6, b.level + 2)}`) as 'h3' | 'h4' | 'h5';
      return <Tag key={i}>{inline(b.children)}</Tag>;
    }
    case 'paragraph':
      return <p key={i}>{inline(b.children)}</p>;
    case 'list':
      return (
        <ul key={i}>
          {b.items.map((item, k) => (
            <li key={k}>{inline(item)}</li>
          ))}
        </ul>
      );
    case 'table':
      return (
        <div key={i} className="sa-table-wrap">
          <table>
            <thead>
              <tr>
                {b.head.map((c, k) => (
                  <th key={k}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((c, k) => (
                    <td key={k}>{inline(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** Renders the stanzas markdown as React elements (never raw HTML). */
export function Stanzas({ markdown }: { markdown: string }) {
  return <div className="sa-verses-body">{dropTitleHeading(parseStanzas(markdown)).map(block)}</div>;
}
