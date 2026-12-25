/**
 * Client-side mirror of the server password policy
 * (backend/src/auth/dto/password-rules.ts). Keep the two in step.
 *
 * Server rule: 8–100 characters; at least one ASCII uppercase letter, one ASCII
 * lowercase letter, and one digit or non-word character (`\W`). Underscore is a
 * word character, so it does NOT count as a symbol.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 100;

export const PASSWORD_HINT =
  'At least 8 characters, with an uppercase letter, a lowercase letter, and a number or symbol.';

/** Same pattern the server applies. */
const PASSWORD_PATTERN = /((?=.*\d)|(?=.*\W+))(?![.\n])(?=.*[A-Z])(?=.*[a-z]).*$/;

/** Returns an error message, or null when the password satisfies the server rules. */
export function validatePassword(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  }
  if (!PASSWORD_PATTERN.test(password)) {
    return 'Password must contain an uppercase letter, a lowercase letter, and a number or symbol.';
  }
  return null;
}
