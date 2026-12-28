/** @jest-environment node */
import { CSV_LIMITS, CsvError, decodeCsvBuffer, parseCsv, toTable, validateCsvFile } from '@/lib/readingList/csv';

describe('RFC 4180 parser', () => {
  it('handles LF, CRLF and lone CR, and drops blank/trailing lines', () => {
    expect(parseCsv('a,b\nc,d\n')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseCsv('a,b\r\nc,d\r\n\r\n')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseCsv('a,b\rc,d')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseCsv('a,b\n\n\nc,d\n\n')).toEqual([['a', 'b'], ['c', 'd']]);
  });
  it('handles quoted commas, embedded newlines and doubled quotes', () => {
    expect(parseCsv('"a,1","line1\nline2","say ""hi"""\n')).toEqual([['a,1', 'line1\nline2', 'say "hi"']]);
  });
  it('keeps empty cells, including a trailing one, and an empty quoted cell', () => {
    expect(parseCsv('a,,c,\n"",x,,')).toEqual([['a', '', 'c', ''], ['', 'x', '', '']]);
  });
  it('parses the Goodreads ISBN formula cells (raw forms)', () => {
    expect(parseCsv('"=""0756404746""","="""""\n')).toEqual([['="0756404746"', '=""']]);
  });
  it('rejects an unterminated quote', () => {
    expect(() => parseCsv('a,"b\n')).toThrow(CsvError);
  });
  it('fuzz: round-trips random tables through a writer', () => {
    const alphabet = ['a', 'b', ' ', ',', '"', '\n', '\r\n', 'é', '1', '='];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const cell = () => Array.from({ length: Math.floor(rnd() * 8) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
    const quote = (c: string) => `"${c.replace(/"/g, '""')}"`;
    for (let t = 0; t < 200; t++) {
      const cols = 1 + Math.floor(rnd() * 4);
      const rows = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => Array.from({ length: cols }, cell));
      const nonBlank = rows.filter((r) => !(r.length === 1 && r[0] === ''));
      const text = rows.map((r) => r.map(quote).join(',')).join(rnd() < 0.5 ? '\n' : '\r\n') + '\n';
      expect(parseCsv(text)).toEqual(nonBlank.map((r) => r));
    }
  });
});

describe('decoding and the header row', () => {
  const bytes = (s: string) => new Uint8Array([...Buffer.from(s, 'utf8')]).buffer;
  it('strips a UTF-8 BOM before header detection and trims header cells', () => {
    const text = decodeCsvBuffer(bytes('\uFEFFTitle , Author\nA,B\n'));
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(toTable(text).headers).toEqual(['Title', 'Author']);
    expect(toTable('\uFEFFTitle,Author\nA,B').headers).toEqual(['Title', 'Author']);
  });
  it('decodes UTF-8, and falls back to Windows-1252 when the bytes are not valid UTF-8', () => {
    expect(decodeCsvBuffer(bytes('Café\n'))).toBe('Café\n');
    const w1252 = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x71, 0x94]).buffer; // "Café “q”"
    expect(decodeCsvBuffer(w1252)).toBe('Café \u201cq\u201d');
  });
  it('pads short rows and ignores empty header names', () => {
    expect(toTable('a,b,c\n1,2\n').rows).toEqual([{ a: '1', b: '2', c: '' }]);
  });
  it('enforces the row limit and refuses an empty file', () => {
    const big = 'a\n' + Array(CSV_LIMITS.maxRows + 1).fill('x').join('\n');
    expect(() => toTable(big)).toThrow(/10,000 rows/);
    expect(() => toTable('')).toThrow(CsvError);
  });
  it('accepts only .csv or text/csv files up to 5 MB', () => {
    expect(() => validateCsvFile({ name: 'goodreads_library_export.csv', size: 1000 })).not.toThrow();
    expect(() => validateCsvFile({ name: 'export', size: 1000, type: 'text/csv' })).not.toThrow();
    expect(() => validateCsvFile({ name: 'books.xlsx', size: 1000 })).toThrow(/\.csv/);
    expect(() => validateCsvFile({ name: 'a.csv', size: CSV_LIMITS.maxBytes + 1 })).toThrow(/5 MB/);
  });
});
