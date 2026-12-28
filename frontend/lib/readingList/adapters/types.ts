/** Import adapters (PRD 17, 9.6). Only the interface is shared; each export format implements it. */
export interface ImportedBook {
  external_id?: string;
  title: string;
  author: string;
  /** Secondary authors, used for a secondary author match only. */
  additional_authors?: string;
  /** Checksum-valid ISBN-13s (ISBN-10 converted). */
  isbns: string[];
  asin?: string;
  /** 0 means unrated. */
  rating: 0 | 1 | 2 | 3 | 4 | 5;
  /** ISO date (YYYY-MM-DD). */
  read_at?: string;
  shelf: string;
}

export interface AdapterParseResult {
  books: ImportedBook[];
  /** Rows on shelves other than `read` (counted, never imported). */
  skippedOtherShelves: number;
  /** Rows without a usable title. */
  skippedInvalid: number;
}

export interface ReadingListAdapter {
  id: 'goodreads' | 'storygraph';
  label: string;
  /** True when the header row has this format's required columns (never an optional one). */
  detect(headers: string[]): boolean;
  parse(rows: Record<string, string>[]): AdapterParseResult;
}
