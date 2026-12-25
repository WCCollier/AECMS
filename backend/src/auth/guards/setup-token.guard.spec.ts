import { UnauthorizedException } from '@nestjs/common';
import { SetupTokenGuard } from './setup-token.guard';

function ctx(header?: string) {
  const req: any = { headers: header ? { authorization: header } : {} };
  return { req, context: { switchToHttp: () => ({ getRequest: () => req }) } as any };
}

function build(payload: any | Error, user: any, access = true) {
  const jwt: any = {
    verify: jest.fn(() => {
      if (payload instanceof Error) throw payload;
      return payload;
    }),
  };
  const config: any = { get: jest.fn().mockReturnValue('secret') };
  const prisma: any = { user: { findUnique: jest.fn().mockResolvedValue(user) } };
  const auth: any = { hasBackstageAccess: jest.fn().mockResolvedValue(access) };
  return { guard: new SetupTokenGuard(jwt, config, prisma, auth), auth };
}

const user = { id: 'u1', email: 'a@x', role_name: 'admin', totp_enabled: false, mfa_exempt: false, deleted_at: null };

describe('SetupTokenGuard', () => {
  it('accepts a setup_2fa token for an unenrolled backstage user', async () => {
    const { guard } = build({ sub: 'u1', scope: 'setup_2fa' }, user);
    const { req, context } = ctx('Bearer t');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user).toEqual({ id: 'u1', email: 'a@x', role: 'admin', fromSetupToken: true });
  });

  it('rejects a setup_2fa token once the user is enrolled', async () => {
    const { guard } = build({ sub: 'u1', scope: 'setup_2fa' }, { ...user, totp_enabled: true });
    await expect(guard.canActivate(ctx('Bearer t').context)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a setup_2fa token when backstage access is gone', async () => {
    const { guard } = build({ sub: 'u1', scope: 'setup_2fa' }, user, false);
    await expect(guard.canActivate(ctx('Bearer t').context)).rejects.toThrow(UnauthorizedException);
  });

  it('accepts a normal backstage token from an exempt user (voluntary enrollment)', async () => {
    const { guard } = build({ sub: 'u1', session_type: 'backstage' }, { ...user, mfa_exempt: true });
    const { req, context } = ctx('Bearer t');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user.fromSetupToken).toBe(false);
  });

  it('accepts a backstage token from an enrolled user', async () => {
    const { guard } = build({ sub: 'u1', session_type: 'backstage' }, { ...user, totp_enabled: true });
    await expect(guard.canActivate(ctx('Bearer t').context)).resolves.toBe(true);
  });

  it('rejects a backstage token from an unenrolled, non-exempt user', async () => {
    const { guard } = build({ sub: 'u1', session_type: 'backstage' }, user);
    await expect(guard.canActivate(ctx('Bearer t').context)).rejects.toThrow(UnauthorizedException);
  });

  it.each([
    ['pre_2fa token', { sub: 'u1', scope: 'pre_2fa' }],
    ['customer token', { sub: 'u1', session_type: 'customer' }],
    ['token with no session type', { sub: 'u1' }],
    ['scoped token that also claims backstage', { sub: 'u1', scope: 'pre_2fa', session_type: 'backstage' }],
  ])('rejects a %s', async (_n, payload) => {
    const { guard } = build(payload, user);
    await expect(guard.canActivate(ctx('Bearer t').context)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects invalid or expired tokens', async () => {
    const { guard } = build(new Error('jwt expired'), user);
    await expect(guard.canActivate(ctx('Bearer t').context)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a missing or non-bearer header', async () => {
    const { guard } = build({ sub: 'u1', scope: 'setup_2fa' }, user);
    await expect(guard.canActivate(ctx().context)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx('Basic abc').context)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects unknown and soft-deleted users', async () => {
    await expect(build({ sub: 'u1', scope: 'setup_2fa' }, null).guard.canActivate(ctx('Bearer t').context)).rejects.toThrow(UnauthorizedException);
    await expect(
      build({ sub: 'u1', scope: 'setup_2fa' }, { ...user, deleted_at: new Date() }).guard.canActivate(ctx('Bearer t').context),
    ).rejects.toThrow(UnauthorizedException);
  });
});
