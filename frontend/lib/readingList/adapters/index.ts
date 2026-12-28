import { goodreadsAdapter } from './goodreads';
import type { ReadingListAdapter } from './types';

export type { ImportedBook, ReadingListAdapter, AdapterParseResult } from './types';

/**
 * Registered adapters. StoryGraph is deferred (PRD 17, 9.0 step 2): no real export was supplied, so only the
 * interface ships. Add its adapter here together with a real fixture.
 */
export const ADAPTERS: ReadingListAdapter[] = [goodreadsAdapter];

export function detectAdapter(headers: string[]): ReadingListAdapter | null {
  return ADAPTERS.find((a) => a.detect(headers)) ?? null;
}
