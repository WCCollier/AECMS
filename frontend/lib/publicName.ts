/**
 * How a person is named on public pages. The public API returns only
 * `{ id, username }` for authors, commenters and uploaders, so the username is
 * all there is to show; with none, a generic label (never an email or real name).
 */
export function publicName(user: { username?: string | null } | null | undefined, fallback = 'Member'): string {
  return user?.username?.trim() || fallback;
}
