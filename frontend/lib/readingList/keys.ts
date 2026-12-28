import { authorKey, normTitle } from './normalize';
import type { ImportedBook } from './adapters/types';

/** Hex SHA-256 via Web Crypto (browsers, and Node 20+ through globalThis.crypto). */
export async function sha256Hex(input: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** sha256(titleKey|authorKey): must equal the backend's titleAuthorHash (golden vectors in both suites). */
export const titleAuthorHash = (title: string, author: string): Promise<string> => sha256Hex(`${normTitle(title)}|${authorKey(author)}`);

/** Dedupe key of an unmatched row: `gr:<Goodreads Book Id>` when the export has one, else `tk:<hash>` (PRD 17, 9.1). */
export async function unmatchedKey(book: Pick<ImportedBook, 'external_id' | 'title' | 'author'>): Promise<string> {
  return book.external_id && /^\d{1,20}$/.test(book.external_id) ? `gr:${book.external_id}` : `tk:${await titleAuthorHash(book.title, book.author)}`;
}
