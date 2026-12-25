import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';

function build(user: any, access = true) {
  const config: any = { get: jest.fn().mockReturnValue('secret') };
  const auth: any = {
    validateUser: jest.fn().mockResolvedValue(user),
    hasBackstageAccess: jest.fn().mockResolvedValue(access),
  };
  return { strategy: new JwtStrategy(config, auth), auth };
}

const user = { id: 'u1', email: 'a@x', role_name: 'admin', first_name: null, last_name: null, totp_enabled: false, mfa_exempt: false };

describe('JwtStrategy.validate', () => {
  it.each(['setup_2fa', 'pre_2fa'])('rejects any token carrying scope %s', async (scope) => {
    const { strategy, auth } = build(user);
    await expect(strategy.validate({ sub: 'u1', scope } as any)).rejects.toThrow(UnauthorizedException);
    expect(auth.validateUser).not.toHaveBeenCalled();
  });

  it('accepts customer tokens regardless of 2FA state', async () => {
    const { strategy } = build(user);
    await expect(strategy.validate({ sub: 'u1', session_type: 'customer' } as any)).resolves.toMatchObject({ id: 'u1', session_type: 'customer' });
  });

  it('defaults a token without session_type to customer', async () => {
    const { strategy } = build(user);
    await expect(strategy.validate({ sub: 'u1' } as any)).resolves.toMatchObject({ session_type: 'customer' });
  });

  it('accepts a backstage token from an enrolled user without an access lookup', async () => {
    const { strategy, auth } = build({ ...user, totp_enabled: true });
    await expect(strategy.validate({ sub: 'u1', session_type: 'backstage' } as any)).resolves.toMatchObject({ session_type: 'backstage' });
    expect(auth.hasBackstageAccess).not.toHaveBeenCalled();
  });

  it('accepts a backstage token from an exempt user who still has access', async () => {
    const { strategy } = build({ ...user, mfa_exempt: true });
    await expect(strategy.validate({ sub: 'u1', session_type: 'backstage' } as any)).resolves.toBeDefined();
  });

  it('rejects a backstage token from an unenrolled, non-exempt user', async () => {
    const { strategy } = build(user);
    await expect(strategy.validate({ sub: 'u1', session_type: 'backstage' } as any)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a backstage token from an exempt user who lost backstage access', async () => {
    const { strategy } = build({ ...user, mfa_exempt: true }, false);
    await expect(strategy.validate({ sub: 'u1', session_type: 'backstage' } as any)).rejects.toThrow(UnauthorizedException);
  });
});
