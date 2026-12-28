/**
 * Returns `input` only when it is a same-site path; otherwise `/`. Closes the open redirect at login
 * (PRD 17, 9.5, Patch S): a single leading `/`; not `//` or `/\`; no scheme (so no `javascript:` or `https:`
 * form, which cannot start with `/`); no control characters, all checked again after each of up to 3 rounds of
 * percent-decoding; at most 512 characters.
 */
export function safeReturnTo(input: string | null | undefined): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > 512) return '/';
  let value = input;
  for (let pass = 0; pass <= 3; pass++) {
    if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return '/';
    if (!/^\/(?![/\\])/.test(value)) return '/';
    let decoded: string;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      return '/';
    }
    if (decoded === value) return input;
    value = decoded;
  }
  return input;
}
