import { ForbiddenException, UnauthorizedException, BadRequestException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as speakeasy from 'speakeasy';
import { AuthService } from './auth.service';

jest.mock('bcrypt');
jest.mock('speakeasy', () => ({ totp: { verify: jest.fn() }, generateSecret: jest.fn() }));

const baseUser = {
  id: 'u1',
  email: 'staff@example.com',
  password_hash: 'hash',
  role_name: 'admin',
  email_verified: true,
  approved_at: new Date(),
  totp_enabled: false,
  totp_secret_enc: null as string | null,
  mfa_exempt: false,
  first_name_enc: null,
  last_name_enc: null,
  deleted_at: null,
};

function build() {
  const prisma: any = {
    user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn().mockResolvedValue({}), count: jest.fn() },
    refreshToken: { findFirst: jest.fn(), create: jest.fn().mockResolvedValue({ id: 'rt-new' }), update: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    agentToken: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    capability: { findFirst: jest.fn().mockResolvedValue({ id: 'cap' }), findMany: jest.fn().mockResolvedValue([]) },
    userCapability: { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
    role: { findUnique: jest.fn().mockResolvedValue({ name: 'admin' }) },
    siteSettings: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const jwt: any = {
    signAsync: jest.fn().mockImplementation(async (payload: any) => (payload.scope ? `tok-${payload.scope}` : 'tok-session')),
    verify: jest.fn(),
  };
  const config: any = {
    get: jest.fn((k: string, d?: string) => ({ 'jwt.secret': 's', 'jwt.expiresIn': '15m', 'jwt.refreshExpiresIn': '7d' } as any)[k] ?? d),
  };
  const email: any = { send: jest.fn().mockResolvedValue({}) };
  const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
  const enc: any = { encrypt: jest.fn().mockResolvedValue('enc'), decrypt: jest.fn().mockResolvedValue('SECRET') };
  const resend: any = {};
  const service = new AuthService(prisma, jwt, config, email, audit, enc, resend, { isConfigured: jest.fn().mockResolvedValue(false), verifyRequired: jest.fn() } as any);
  return { service, prisma, jwt, email, audit, enc };
}

describe('AuthService — MFA enforcement', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    (speakeasy.totp.verify as jest.Mock).mockReturnValue(true);
  });

  describe('adminLogin', () => {
    const dto = () => ({ email: 'Staff@Example.com', password: 'pw' });

    it('challenges an enrolled user for TOTP', async () => {
      const { service, prisma } = build();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, totp_enabled: true });
      const res = await service.adminLogin(dto());
      expect(res).toEqual({ requiresTwoFactor: true, preAuthToken: 'tok-pre_2fa' });
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('still challenges an enrolled user who is also exempt', async () => {
      const { service, prisma } = build();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, totp_enabled: true, mfa_exempt: true });
      const res = await service.adminLogin(dto());
      expect(res.requiresTwoFactor).toBe(true);
      expect(res.accessToken).toBeUndefined();
    });

    it('issues only a setup token to an unenrolled, non-exempt user', async () => {
      const { service, prisma, jwt } = build();
      prisma.user.findUnique.mockResolvedValue(baseUser);
      const res = await service.adminLogin(dto());
      expect(res.twoFactorSetupRequired).toBe(true);
      expect(res.requiresTwoFactor).toBe(false);
      expect(res.setupToken).toBe('tok-setup_2fa');
      expect(res.accessToken).toBeUndefined();
      expect(res.refreshToken).toBeUndefined();
      expect(res.user?.id).toBe('u1');
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
      expect(jwt.signAsync).toHaveBeenCalledTimes(1);
      expect(jwt.signAsync).toHaveBeenCalledWith({ sub: 'u1', scope: 'setup_2fa' }, expect.objectContaining({ expiresIn: '15m' }));
    });

    it('issues full backstage tokens to an unenrolled exempt user, without a setup flag', async () => {
      const { service, prisma } = build();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, mfa_exempt: true });
      const res = await service.adminLogin(dto());
      expect(res.accessToken).toBe('tok-session');
      expect(res.refreshToken).toBe('tok-session');
      expect(res.twoFactorSetupRequired).toBeUndefined();
      expect(prisma.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ session_type: 'backstage' }) }),
      );
    });

    it('lets the Owner reach the setup gate without a capability lookup', async () => {
      const { service, prisma } = build();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, role_name: 'owner' });
      const res = await service.adminLogin(dto());
      expect(res.setupToken).toBeDefined();
      expect(prisma.capability.findFirst).not.toHaveBeenCalled();
    });

    it('403s a user without backstage access and lazily clears a stale exemption', async () => {
      const { service, prisma } = build();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, mfa_exempt: true });
      prisma.capability.findFirst.mockResolvedValue(null);
      await expect(service.adminLogin(dto())).rejects.toThrow(ForbiddenException);
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { mfa_exempt: false } });
    });

    it('403s a user without access and no exemption without writing', async () => {
      const { service, prisma } = build();
      prisma.user.findUnique.mockResolvedValue(baseUser);
      prisma.capability.findFirst.mockResolvedValue(null);
      await expect(service.adminLogin(dto())).rejects.toThrow(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('enableTwoFactor', () => {
    it('mints full backstage tokens, revokes other sessions and audits', async () => {
      const { service, prisma, audit } = build();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, totp_secret_enc: 'enc' });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      const res = await service.enableTwoFactor('u1', '123456');
      expect(res.message).toBe('2FA enabled successfully');
      expect(res.accessToken).toBe('tok-session');
      expect(res.refreshToken).toBe('tok-session');
      expect(res.user.id).toBe('u1');
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { totp_enabled: true } });
      expect(prisma.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ session_type: 'backstage' }) }),
      );
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ session_type: 'backstage', id: { not: 'rt-new' } }) }),
      );
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'auth.2fa_enabled' }));
    });

    it('rejects a wrong code without enabling or issuing tokens', async () => {
      const { service, prisma } = build();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, totp_secret_enc: 'enc' });
      (speakeasy.totp.verify as jest.Mock).mockReturnValue(false);
      await expect(service.enableTwoFactor('u1', '000000')).rejects.toThrow(BadRequestException);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });
  });

  describe('refreshTokens', () => {
    const stored = (over: any = {}, sessionType = 'backstage') => ({
      id: 'rt1',
      session_type: sessionType,
      user: { ...baseUser, ...over },
    });

    it('rejects scoped JWTs outright', async () => {
      const { service, jwt, prisma } = build();
      jwt.verify.mockReturnValue({ sub: 'u1', scope: 'setup_2fa' });
      await expect(service.refreshTokens('x')).rejects.toThrow(UnauthorizedException);
      expect(prisma.refreshToken.findFirst).not.toHaveBeenCalled();
    });

    it('rotates a backstage session for an enrolled user', async () => {
      const { service, jwt, prisma } = build();
      jwt.verify.mockReturnValue({ sub: 'u1' });
      prisma.refreshToken.findFirst.mockResolvedValue(stored({ totp_enabled: true }));
      const res = await service.refreshTokens('x');
      expect(res.accessToken).toBe('tok-session');
    });

    it('rotates a backstage session for an exempt user', async () => {
      const { service, jwt, prisma } = build();
      jwt.verify.mockReturnValue({ sub: 'u1' });
      prisma.refreshToken.findFirst.mockResolvedValue(stored({ mfa_exempt: true }));
      await expect(service.refreshTokens('x')).resolves.toBeDefined();
    });

    it('revokes and rejects a backstage session for an unenrolled, non-exempt user', async () => {
      const { service, jwt, prisma } = build();
      jwt.verify.mockReturnValue({ sub: 'u1' });
      prisma.refreshToken.findFirst.mockResolvedValue(stored());
      await expect(service.refreshTokens('x')).rejects.toThrow(UnauthorizedException);
      expect(prisma.refreshToken.update).toHaveBeenCalledWith({ where: { id: 'rt1' }, data: { revoked_at: expect.any(Date) } });
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('revokes and rejects when backstage access has been lost', async () => {
      const { service, jwt, prisma } = build();
      jwt.verify.mockReturnValue({ sub: 'u1' });
      prisma.refreshToken.findFirst.mockResolvedValue(stored({ totp_enabled: true }));
      prisma.capability.findFirst.mockResolvedValue(null);
      await expect(service.refreshTokens('x')).rejects.toThrow(UnauthorizedException);
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('does not apply the MFA rule to customer sessions', async () => {
      const { service, jwt, prisma } = build();
      jwt.verify.mockReturnValue({ sub: 'u1' });
      prisma.refreshToken.findFirst.mockResolvedValue(stored({}, 'customer'));
      await expect(service.refreshTokens('x')).resolves.toBeDefined();
    });
  });

  describe('listUsers', () => {
    const rows = [
      { id: 'o', role_name: 'owner', totp_enabled: true, mfa_exempt: false, email: 'o@x' },
      { id: 'a', role_name: 'admin', totp_enabled: false, mfa_exempt: true, email: 'a@x' },
      { id: 'm', role_name: 'member', totp_enabled: false, mfa_exempt: false, email: 'm@x' },
      { id: 'd', role_name: 'member', totp_enabled: false, mfa_exempt: false, email: 'd@x' },
    ];

    it('omits MFA fields without user.manage_mfa and runs no access queries', async () => {
      const { service, prisma } = build();
      prisma.user.findMany.mockResolvedValue(rows);
      prisma.user.count.mockResolvedValue(4);
      const res = await service.listUsers(1, 20);
      expect(res.data[0]).not.toHaveProperty('totp_enabled');
      expect(res.data[0]).not.toHaveProperty('has_backstage_access');
      expect(prisma.capability.findMany).not.toHaveBeenCalled();
    });

    it('batches access lookups for the whole page', async () => {
      const { service, prisma } = build();
      prisma.user.findMany.mockResolvedValue(rows);
      prisma.user.count.mockResolvedValue(4);
      // admin role has a backstage capability; member does not; 'd' has a direct grant
      prisma.capability.findMany.mockResolvedValue([{ role_capabilities: [{ role_name: 'admin' }] }]);
      prisma.userCapability.findMany.mockResolvedValue([{ user_id: 'd' }]);
      const res = await service.listUsers(1, 20, undefined, true);
      const byId = Object.fromEntries(res.data.map((u: any) => [u.id, u]));
      expect(byId.o.has_backstage_access).toBe(true);
      expect(byId.a).toMatchObject({ has_backstage_access: true, mfa_exempt: true, totp_enabled: false });
      expect(byId.m.has_backstage_access).toBe(false);
      expect(byId.d.has_backstage_access).toBe(true);
      expect(prisma.capability.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.userCapability.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateUserRole', () => {
    function setup(actorRole: string, targetOver: any = {}) {
      const ctx = build();
      ctx.prisma.user.findFirst.mockResolvedValue({ ...baseUser, id: 't', role_name: 'member', ...targetOver });
      ctx.prisma.user.findUnique.mockResolvedValue({ role_name: actorRole });
      return ctx;
    }

    it('blocks a non-owner from creating an Owner', async () => {
      const { service, prisma } = setup('admin');
      await expect(service.updateUserRole('a', 't', 'owner')).rejects.toThrow(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('blocks a non-owner from demoting an Owner', async () => {
      const { service, prisma } = setup('admin', { role_name: 'owner' });
      await expect(service.updateUserRole('a', 't', 'member')).rejects.toThrow(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('lets an Owner make another Owner', async () => {
      const { service, prisma } = setup('owner');
      await service.updateUserRole('o', 't', 'owner');
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 't' }, data: { role_name: 'owner' } });
    });

    it('lets a non-owner make ordinary role changes', async () => {
      const { service, prisma } = setup('admin');
      await service.updateUserRole('a', 't', 'admin');
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 't' }, data: { role_name: 'admin' } });
    });

    it('clears mfa_exempt when the new role has no backstage access', async () => {
      const { service, prisma } = setup('owner', { role_name: 'admin', mfa_exempt: true });
      prisma.capability.findFirst.mockResolvedValue(null);
      await service.updateUserRole('o', 't', 'member');
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 't' }, data: { mfa_exempt: false } });
    });

    it('keeps mfa_exempt when the new role still has backstage access', async () => {
      const { service, prisma } = setup('owner', { role_name: 'member', mfa_exempt: true });
      await service.updateUserRole('o', 't', 'admin');
      expect(prisma.user.update).not.toHaveBeenCalledWith({ where: { id: 't' }, data: { mfa_exempt: false } });
    });
  });

  describe('setMfaExempt', () => {
    const target = { ...baseUser, id: 't', email: 't@example.com' };

    it('rejects self', async () => {
      const { service } = build();
      await expect(service.setMfaExempt('t', 't', true)).rejects.toThrow(ForbiddenException);
    });

    it('rejects an Owner target', async () => {
      const { service, prisma } = build();
      prisma.user.findFirst.mockResolvedValue({ ...target, role_name: 'owner' });
      await expect(service.setMfaExempt('a', 't', true)).rejects.toThrow(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('rejects a target with no backstage access', async () => {
      const { service, prisma } = build();
      prisma.user.findFirst.mockResolvedValue(target);
      prisma.capability.findFirst.mockResolvedValue(null);
      await expect(service.setMfaExempt('a', 't', true)).rejects.toThrow(BadRequestException);
    });

    it('404s a missing target', async () => {
      const { service, prisma } = build();
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(service.setMfaExempt('a', 't', true)).rejects.toThrow(NotFoundException);
    });

    it('updates, audits before/after and emails the target', async () => {
      const { service, prisma, audit, email } = build();
      prisma.user.findFirst.mockResolvedValue(target);
      const res = await service.setMfaExempt('a', 't', true);
      expect(res.mfa_exempt).toBe(true);
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 't' }, data: { mfa_exempt: true } });
      expect(audit.log).toHaveBeenCalledWith({
        event_type: 'user.mfa_exempt_changed',
        user_id: 'a',
        metadata: { target_id: 't', target_email: 't@example.com', before: false, after: true },
      });
      expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ to: 't@example.com' }));
    });

    it('does not fail when the notification email throws', async () => {
      const { service, prisma, email } = build();
      prisma.user.findFirst.mockResolvedValue(target);
      email.send.mockRejectedValue(new Error('smtp down'));
      const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      await expect(service.setMfaExempt('a', 't', false)).resolves.toMatchObject({ mfa_exempt: false });
      spy.mockRestore();
    });
  });

  describe('resetTwoFactor', () => {
    const target = { ...baseUser, id: 't', email: 't@example.com', totp_enabled: true };
    function setup(actorRole = 'admin') {
      const ctx = build();
      ctx.prisma.user.findFirst.mockResolvedValue(target);
      ctx.prisma.user.findUnique.mockResolvedValue({ ...baseUser, id: 'a', role_name: actorRole, totp_enabled: true, totp_secret_enc: 'enc' });
      return ctx;
    }

    it('rejects self-reset before any TOTP check', async () => {
      const { service } = setup();
      await expect(service.resetTwoFactor('t', 't', '123456')).rejects.toThrow(ForbiddenException);
      expect(speakeasy.totp.verify).not.toHaveBeenCalled();
    });

    it('requires a valid TOTP code from the actor', async () => {
      const { service, prisma } = setup();
      (speakeasy.totp.verify as jest.Mock).mockReturnValue(false);
      await expect(service.resetTwoFactor('a', 't', '000000')).rejects.toThrow(UnauthorizedException);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('requires the actor to be enrolled themselves', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, id: 'a', totp_enabled: false });
      await expect(service.resetTwoFactor('a', 't', '123456')).rejects.toThrow(BadRequestException);
    });

    it('clears enrollment, revokes backstage sessions and agent tokens, audits, emails', async () => {
      const { service, prisma, audit, email } = setup();
      const res = await service.resetTwoFactor('a', 't', '123456');
      expect(res.message).toMatch(/reset/i);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 't' },
        data: { totp_enabled: false, totp_secret_enc: null, totp_backup_codes: [] },
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { user_id: 't', session_type: 'backstage', revoked_at: null },
        data: { revoked_at: expect.any(Date) },
      });
      expect(prisma.agentToken.updateMany).toHaveBeenCalledWith({
        where: { user_id: 't', endpoint: 'backstage', revoked_at: null },
        data: { revoked_at: expect.any(Date) },
      });
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'user.mfa_reset', user_id: 'a' }));
      expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ to: 't@example.com' }));
    });

    it('stops a non-owner resetting the Owner', async () => {
      const { service, prisma } = setup('admin');
      prisma.user.findFirst.mockResolvedValue({ ...target, role_name: 'owner' });
      await expect(service.resetTwoFactor('a', 't', '123456')).rejects.toThrow(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('survives email failure', async () => {
      const { service, email } = setup();
      email.send.mockRejectedValue(new Error('smtp down'));
      const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      await expect(service.resetTwoFactor('a', 't', '123456')).resolves.toBeDefined();
      spy.mockRestore();
    });
  });
});
