/**
 * FR-021 — the delivery methods ("readers") for which Option C device links are offered, and
 * whose browser-download route is verified by member confirmation.
 *
 * Keep in step with the `deviceLink: 'untested'` entries in frontend/components/digital/readerGuides.ts
 * (a frontend test pins the same list). Kindle is delivered by email and NOOK GlowLight has no link,
 * so neither appears here. The ids are a stable API: they are stored in the database.
 */
export const DEVICE_LINK_METHODS: Readonly<Record<string, string>> = {
  'nook-tablet': 'NOOK tablet',
  kobo: 'Kobo',
  pocketbook: 'PocketBook',
  boox: 'Boox',
  'apple-books': 'Apple Books',
  'google-play-books': 'Google Play Books',
  other: 'Other reader',
};

export const DEVICE_LINK_METHOD_IDS: readonly string[] =
  Object.keys(DEVICE_LINK_METHODS);

export function isDeviceLinkMethod(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    Object.prototype.hasOwnProperty.call(DEVICE_LINK_METHODS, id)
  );
}
