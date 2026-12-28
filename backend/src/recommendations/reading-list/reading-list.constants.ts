/** Shared by the controller decorator and main.ts (PRD 17, 9.4): the Express path Nest routes the import at. */
export const READING_LIST_IMPORT_PATH = '/recommendations/me/reading-list/import';
export const READING_LIST_IMPORT_BODY_LIMIT = '1mb';

export const READING_LIST_KEY = 'recommendations.reading_list';
export type ReadingListMode = 'off' | 'owner' | 'on';

/** Anything but exactly `owner` or `on` means `off` (code default). */
export function normalizeReadingListMode(raw: unknown): ReadingListMode {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === 'owner' || v === 'on' ? v : 'off';
}

export const RETENTION_LIMIT = 5000;
export const RETENTION_MONTHS = 18;
export const IMPORT_MAX_ITEMS = 500;

export const SOURCE_KEY_UNMATCHED = /^(gr:[0-9]{1,20}|tk:[0-9a-f]{64})$/;
