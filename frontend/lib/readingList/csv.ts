/**
 * Small RFC 4180 CSV parser plus the file-reading rules of PRD 17, 9.6. The raw file never leaves the device.
 */

export const CSV_LIMITS = { maxBytes: 5 * 1024 * 1024, maxRows: 10_000 } as const;

export class CsvError extends Error {}

/** Parses CSV text into rows of cells. Handles CRLF, LF and lone CR, quoted fields with embedded newlines and doubled quotes. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const n = text.length;
  const endRow = () => {
    row.push(cell);
    cell = '';
    // a blank line parses as a single empty cell: not a record
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      i++;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
      i++;
    } else if (ch === '\r') {
      endRow();
      i += text[i + 1] === '\n' ? 2 : 1;
    } else if (ch === '\n') {
      endRow();
      i++;
    } else {
      cell += ch;
      i++;
    }
  }
  if (quoted) throw new CsvError('The file ends inside a quoted field, so it is not a valid CSV.');
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

/** UTF-8 first (strict); on a decoding error Windows-1252. A leading BOM is removed. Never uses File.text(). */
export function decodeCsvBuffer(buf: ArrayBuffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder('windows-1252').decode(buf);
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export interface CsvTable {
  headers: string[];
  rows: Record<string, string>[];
}

/** Header cells are trimmed; every row becomes a header->value record. Short rows are padded with empty strings. */
export function toTable(text: string): CsvTable {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const all = parseCsv(clean);
  if (all.length === 0) throw new CsvError('The file is empty.');
  const headers = all[0].map((h) => h.trim());
  const body = all.slice(1);
  if (body.length > CSV_LIMITS.maxRows) throw new CsvError(`The file has more than ${CSV_LIMITS.maxRows.toLocaleString()} rows.`);
  const rows = body.map((cells) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) rec[h] = cells[idx] ?? '';
    });
    return rec;
  });
  return { headers, rows };
}

/** Rejects files that are too big or not CSV before anything is read (`.csv` or `text/csv` only). */
export function validateCsvFile(file: { name: string; size: number; type?: string }): void {
  if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') throw new CsvError('Please choose a .csv file exported from Goodreads.');
  if (file.size > CSV_LIMITS.maxBytes) throw new CsvError('That file is larger than 5 MB.');
}

export async function readCsvFile(file: File): Promise<CsvTable> {
  validateCsvFile(file);
  return toTable(decodeCsvBuffer(await file.arrayBuffer()));
}
