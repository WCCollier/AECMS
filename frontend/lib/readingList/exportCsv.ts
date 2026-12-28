import type { ListItem } from './api';

/** RFC 4180 field plus a leading quote on formula-looking text (same guard as the backend suggestions export). */
export function csvField(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The member's own list as CSV, built in the browser from the GET payload. */
export function readingListCsv(items: ListItem[]): string {
  const head = ['Title', 'Author', 'My Rating', 'Date Read', 'Source', 'Status'];
  const lines = items.map((i) =>
    [i.node?.name ?? '', i.node?.author ?? '', i.rating ?? '', i.read_at ?? '', i.source, i.node?.status === 'archived' ? `Removed in wave ${i.node.archived_in_wave ?? '?'}` : 'In graph'].map(csvField).join(','),
  );
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}
