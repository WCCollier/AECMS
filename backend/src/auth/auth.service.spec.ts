import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConflictException,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { CaptchaService } from './captcha.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { EncryptionService } from '../encryption/encryption.service';
import * as bcrypt from 'bcrypt';
import { EMAIL_PROVIDER } from '../email/email.interface';
import { ResendBroadcastService } from '../email/resend-broadcast.service';

describe('AuthService', () => {
  let service: AuthService;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let configService: ConfigService;

  const mockUser = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    email: 'test@example.com',
    password_hash: '$2b$12$KIXhash...',
    first_name: 'Test',
    last_name: 'User',
    role_name: 'member',
    approved_at: null,
    email_verified: true,
    created_at: new Date(),
    updated_at: new Date(),
  };

  const mockPrismaService = {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    refreshToken: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    siteSettings: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    capability: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    roleCapability: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    userCapability: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    userReadingItem: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    userReadingProfile: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops)),
  };

  const mockJwtService = {
    signAsync: jest.fn(),
    verify: jest.fn(),
  };

  const mockConfigService = {
    get: jest.fn((key: string, defaultValue?: string) => {
      const config: Record<string, string> = {
        'jwt.secret': 'test-secret',
        'jwt.expiresIn': '15m',
        'jwt.refreshExpiresIn': '7d',
        'APP_URL': 'http://localhost:3000',
      };
      return config[key] || defaultValue;
    }),
  };

  const mockEmailProvider = {
    send: jest.fn().mockResolvedValue({ success: true, messageId: 'test-msg-id' }),
    sendWithAttachment: jest.fn().mockResolvedValue({ success: true }),
    verify: jest.fn().mockResolvedValue(true),
    getProviderType: jest.fn().mockReturnValue('console'),
  };

  const mockEncryptionService = {
    encrypt: jest.fn().mockResolvedValue('encrypted'),
    decrypt: jest.fn().mockResolvedValue(null),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: JwtService, useValue: mockJwtService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: EMAIL_PROVIDER, useValue: mockEmailProvider },
        { provide: AuditLogService, useValue: { log: jest.fn() } },
        { provide: EncryptionService, useValue: mockEncryptionService },
        { provide: CaptchaService, useValue: { isConfigured: jest.fn().mockResolvedValue(false), verifyRequired: jest.fn() } },
        { provide: ResendBroadcastService, useValue: { syncNewContact: jest.fn().mockResolvedValue(undefined) } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    prisma = module.get<PrismaService>(PrismaService);
    jwtService = module.get<JwtService>(JwtService);
    configService = module.get<ConfigService>(ConfigService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('register', () => {
    it('should successfully register a new user and send verification email', async () => {
      const registerDto = {
        email: 'newuser@example.com',
        password: 'Password123!',
        username: 'newuser',
        firstName: 'New',
        lastName: 'User',
      };

      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        ...mockUser,
        id: 'new-user-id',
        email: registerDto.email,
        first_name: registerDto.firstName,
        last_name: registerDto.lastName,
        email_verified: false,
      });

      const result = await service.register(registerDto);

      expect(result).toHaveProperty('message');
      expect(result).toHaveProperty('userId');
      expect(result.message).toContain('verify');
      expect(mockPrismaService.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: registerDto.email,
          email_verified: false,
          email_verification_token: expect.any(String),
          email_verification_expires: expect.any(Date),
        }),
      });
      expect(mockEmailProvider.send).toHaveBeenCalled();
    });

    it('should throw ConflictException if user already exists', async () => {
      const registerDto = {
        email: 'existing@example.com',
        password: 'Password123!',
        username: 'existinguser',
      };

      mockPrismaService.user.findUnique.mockResolvedValue(mockUser);

      await expect(service.register(registerDto)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('login', () => {
    it('should successfully login with valid credentials', async () => {
      const loginDto = {
        email: 'test@example.com',
        password: 'Password123!',
      };

      const hashedPassword = await bcrypt.hash(loginDto.password, 12);
      mockPrismaService.user.findUnique.mockResolvedValue({
        ...mockUser,
        password_hash: hashedPassword,
      });
      mockPrismaService.user.update.mockResolvedValue(mockUser);
      mockJwtService.signAsync
        .mockResolvedValueOnce('access-token')
        .mockResolvedValueOnce('refresh-token');
      mockPrismaService.refreshToken.create.mockResolvedValue({});

      const result = await service.login(loginDto);

      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');
      expect(result.user.email).toBe(loginDto.email);
      expect(mockPrismaService.user.update).toHaveBeenCalled();
    });

    it('should throw UnauthorizedException with invalid email', async () => {
      const loginDto = {
        email: 'nonexistent@example.com',
        password: 'Password123!',
      };

      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should throw UnauthorizedException with invalid password', async () => {
      const loginDto = {
        email: 'test@example.com',
        password: 'WrongPassword123!',
      };

      const hashedPassword = await bcrypt.hash('CorrectPassword123!', 12);
      mockPrismaService.user.findUnique.mockResolvedValue({
        ...mockUser,
        password_hash: hashedPassword,
      });

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should throw UnauthorizedException if email not verified', async () => {
      const loginDto = {
        email: 'test@example.com',
        password: 'Password123!',
      };

      const hashedPassword = await bcrypt.hash(loginDto.password, 12);
      mockPrismaService.user.findUnique.mockResolvedValue({
        ...mockUser,
        password_hash: hashedPassword,
        email_verified: false,
      });

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('refreshTokens', () => {
    it('should successfully refresh tokens', async () => {
      const refreshToken = 'valid-refresh-token';
      const tokenPayload = {
        sub: mockUser.id,
        email: mockUser.email,
        role: mockUser.role,
      };

      mockJwtService.verify.mockReturnValue(tokenPayload);
      mockPrismaService.refreshToken.findFirst.mockResolvedValue({
        id: 'token-id',
        user_id: mockUser.id,
        token_hash: 'hashed-token',
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        created_at: new Date(),
        revoked_at: null,
        user: mockUser,
      });
      mockPrismaService.refreshToken.update.mockResolvedValue({});
      mockJwtService.signAsync
        .mockResolvedValueOnce('new-access-token')
        .mockResolvedValueOnce('new-refresh-token');
      mockPrismaService.refreshToken.create.mockResolvedValue({});

      const result = await service.refreshTokens(refreshToken);

      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');
      expect(mockPrismaService.refreshToken.update).toHaveBeenCalled();
    });

    it('should throw UnauthorizedException with invalid refresh token', async () => {
      const refreshToken = 'invalid-refresh-token';

      mockJwtService.verify.mockImplementation(() => {
        throw new Error('Invalid token');
      });

      await expect(service.refreshTokens(refreshToken)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('logout', () => {
    it('should successfully logout user', async () => {
      const userId = mockUser.id;
      const refreshToken = 'refresh-token';

      mockPrismaService.refreshToken.updateMany.mockResolvedValue({
        count: 1,
      });

      await service.logout(userId, refreshToken);

      expect(mockPrismaService.refreshToken.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          user_id: userId,
        }),
        data: expect.objectContaining({
          revoked_at: expect.any(Date),
        }),
      });
    });
  });

  describe('logoutAll', () => {
    it('should revoke all refresh tokens for user', async () => {
      const userId = mockUser.id;

      mockPrismaService.refreshToken.updateMany.mockResolvedValue({
        count: 3,
      });

      await service.logoutAll(userId);

      expect(mockPrismaService.refreshToken.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          user_id: userId,
          revoked_at: null,
        }),
        data: expect.objectContaining({
          revoked_at: expect.any(Date),
        }),
      });
    });
  });

  describe('validateUser', () => {
    it('should return user if found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(mockUser);

      const result = await service.validateUser(mockUser.id);

      expect(result.id).toBe(mockUser.id);
      expect(result.email).toBe(mockUser.email);
      expect(result.role_name).toBe(mockUser.role_name);
    });

    it('should throw NotFoundException if user not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await expect(service.validateUser('nonexistent-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('verifyEmail', () => {
    beforeEach(() => {
      mockPrismaService.user.findFirst = jest.fn();
    });

    it('should verify email with valid token', async () => {
      const token = 'valid-verification-token';
      mockPrismaService.user.findFirst.mockResolvedValue({
        ...mockUser,
        email_verified: false,
        email_verification_token: token,
        email_verification_expires: new Date(Date.now() + 3600000),
      });
      mockPrismaService.user.update.mockResolvedValue({
        ...mockUser,
        email_verified: true,
      });

      const result = await service.verifyEmail(token);

      expect(result.message).toContain('verified');
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: mockUser.id },
        data: {
          email_verified: true,
          email_verification_token: null,
          email_verification_expires: null,
        },
      });
    });

    it('should throw BadRequestException for invalid token', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);

      await expect(service.verifyEmail('invalid-token')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException for expired token', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        ...mockUser,
        email_verified: false,
        email_verification_token: 'expired-token',
        email_verification_expires: new Date(Date.now() - 3600000), // 1 hour ago
      });

      await expect(service.verifyEmail('expired-token')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('reports approval_pending: false when no approval gate is on, true when it is (PRD 17, D22)', async () => {
      const unverified = { ...mockUser, email_verified: false, email_verification_token: 't', email_verification_expires: new Date(Date.now() + 3600000) };
      mockPrismaService.user.findFirst.mockResolvedValue(unverified);
      mockPrismaService.user.update.mockResolvedValue({ ...mockUser, email_verified: true });
      const gate = jest.spyOn(service as any, 'isApprovalRequired');
      const notify = jest.spyOn(service as any, 'notifyApprovers').mockResolvedValue(undefined);

      gate.mockResolvedValue(false);
      const open = await service.verifyEmail('t');
      expect(open).toEqual({ message: 'Email verified successfully. You can now log in.', approval_pending: false });

      gate.mockResolvedValue(true);
      const gated = await service.verifyEmail('t');
      expect(gated.approval_pending).toBe(true);
      expect(gated.message).toBe('Email verified. Your account is awaiting admin approval. You will receive an email once it is reviewed.');
      gate.mockRestore();
      notify.mockRestore();
    });

    it('should return success message if already verified', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        ...mockUser,
        email_verified: true,
      });

      const result = await service.verifyEmail('some-token');

      expect(result.message).toContain('already verified');
    });
  });

  describe('resendVerificationEmail', () => {
    beforeEach(() => {
      mockPrismaService.user.findUnique.mockReset();
    });

    it('should resend verification email for unverified user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        ...mockUser,
        email_verified: false,
      });
      mockPrismaService.user.update.mockResolvedValue({
        ...mockUser,
        email_verification_token: 'new-token',
      });

      const result = await service.resendVerificationEmail(mockUser.email);

      expect(result.message).toContain('verification link');
      expect(mockPrismaService.user.update).toHaveBeenCalled();
      expect(mockEmailProvider.send).toHaveBeenCalled();
    });

    it('should throw BadRequestException if already verified', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        ...mockUser,
        email_verified: true,
      });

      await expect(
        service.resendVerificationEmail(mockUser.email),
      ).rejects.toThrow(BadRequestException);
    });

    it('should return generic message for non-existent email (security)', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      const result = await service.resendVerificationEmail('nonexistent@example.com');

      // Should not reveal whether account exists
      expect(result.message).toContain('If an account exists');
    });
  });

  describe('deleteAccount (reading-list purge, PRD 17, 9.3)', () => {
    it('soft-deletes the user and purges their reading items and profile in one transaction', async () => {
      const bcrypt = require('bcrypt');
      const hash = await bcrypt.hash('Correct1!pass', 4);
      mockPrismaService.user.findUnique.mockResolvedValue({ ...mockUser, password_hash: hash });
      mockPrismaService.user.update.mockResolvedValue({});
      mockPrismaService.$transaction.mockClear();
      mockPrismaService.userReadingItem.deleteMany.mockClear();
      mockPrismaService.userReadingProfile.deleteMany.mockClear();

      await service.deleteAccount(mockUser.id, 'Correct1!pass');

      expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.$transaction.mock.calls[0][0]).toHaveLength(3);
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({ where: { id: mockUser.id }, data: { deleted_at: expect.any(Date) } });
      expect(mockPrismaService.userReadingItem.deleteMany).toHaveBeenCalledWith({ where: { user_id: mockUser.id } });
      expect(mockPrismaService.userReadingProfile.deleteMany).toHaveBeenCalledWith({ where: { user_id: mockUser.id } });
    });

    it('purges nothing when the password is wrong', async () => {
      const bcrypt = require('bcrypt');
      mockPrismaService.user.findUnique.mockResolvedValue({ ...mockUser, password_hash: await bcrypt.hash('Correct1!pass', 4) });
      mockPrismaService.userReadingItem.deleteMany.mockClear();
      await expect(service.deleteAccount(mockUser.id, 'nope')).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.userReadingItem.deleteMany).not.toHaveBeenCalled();
    });
  });
});
