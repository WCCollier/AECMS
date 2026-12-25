import { PASSWORD_HINT, validatePassword } from '@/lib/passwordRules';

// Keep in step with backend/src/auth/dto/password-rules.spec.ts — same vectors.
const PASSWORD_VECTORS: [string, string, boolean][] = [
  ['valid: upper, lower, digit', 'Abcdefg1', true],
  ['valid: upper, lower, symbol', 'Abcdefg!', true],
  ['valid: long passphrase with space + digit', 'Correct horse battery 9', true],
  ['valid: exactly 100 chars', 'Aa1' + 'x'.repeat(97), true],
  ['too short (7)', 'Abcde1!', false],
  ['too long (101)', 'Aa1' + 'x'.repeat(98), false],
  ['no uppercase', 'abcdefg1', false],
  ['no lowercase', 'ABCDEFG1', false],
  ['no digit or symbol', 'Abcdefgh', false],
  ['underscore alone does not count as a symbol', 'Abcdefg_', false],
  ['underscore with a digit is fine', 'Abcdef_1', true],
  ['empty', '', false],
];

describe('validatePassword', () => {
  it.each(PASSWORD_VECTORS)('%s', (_label, password, ok) => {
    const result = validatePassword(password);
    if (ok) expect(result).toBeNull();
    else expect(typeof result).toBe('string');
  });

  it('gives a length message for short and long passwords', () => {
    expect(validatePassword('Ab1')).toMatch(/at least 8/);
    expect(validatePassword('Aa1' + 'x'.repeat(98))).toMatch(/at most 100/);
  });

  it('gives a composition message otherwise', () => {
    expect(validatePassword('abcdefgh')).toMatch(/uppercase letter, a lowercase letter, and a number or symbol/);
  });

  it('exposes the hint shown on forms', () => {
    expect(PASSWORD_HINT).toBe('At least 8 characters, with an uppercase letter, a lowercase letter, and a number or symbol.');
  });
});
