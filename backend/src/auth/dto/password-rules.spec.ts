import 'reflect-metadata';
import { validateSync } from 'class-validator';
import { RegisterDto } from './register.dto';
import { ResetPasswordDto } from './reset-password.dto';
import { ChangePasswordDto } from './change-password.dto';

/** Keep in step with frontend/lib/passwordRules.spec.ts — same vectors. */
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

const make = (Cls: any, field: string, password: string) => {
  const dto = new Cls();
  if (Cls === RegisterDto) Object.assign(dto, { email: 'a@b.co', username: 'validname' });
  if (Cls === ResetPasswordDto) dto.token = 'tok';
  if (Cls === ChangePasswordDto) dto.currentPassword = 'old';
  dto[field] = password;
  return validateSync(dto).filter((e) => e.property === field);
};

describe.each([
  ['RegisterDto', RegisterDto, 'password'],
  ['ResetPasswordDto', ResetPasswordDto, 'newPassword'],
  ['ChangePasswordDto', ChangePasswordDto, 'newPassword'],
])('%s password rules', (_name, Cls, field) => {
  it.each(PASSWORD_VECTORS)('%s', (_label, password, ok) => {
    expect(make(Cls, field, password).length === 0).toBe(ok);
  });

  it('uses the shared message for the composition rule', () => {
    const errors = make(Cls, field, 'abcdefgh');
    const messages = errors.flatMap((e) => Object.values(e.constraints ?? {}));
    expect(messages).toContain(
      'Password must contain at least one uppercase letter, one lowercase letter, and one number or special character',
    );
  });

  it('rejects non-strings', () => {
    expect(make(Cls, field, 12345678 as any).length).toBeGreaterThan(0);
  });
});
