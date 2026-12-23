/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- mock-heavy spec: jest.fn() mocks are untyped */
import { Test, TestingModule } from '@nestjs/testing';
import { KindleService } from './kindle.service';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_PROVIDER } from '../storage';
import { EMAIL_PROVIDER } from '../email';
import { PersonalizationService } from './personalization.service';
import { DigitalProductsService } from './digital-products.service';
import { DownloadLogService } from './download-log.service';
import { SettingsService } from '../settings/settings.service';
import { EncryptionService } from '../encryption/encryption.service';
import {
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';

describe('KindleService', () => {
  let service: KindleService;
  let prisma: any;
  let storageProvider: any;
  let emailProvider: any;
  let personalizationService: any;

  const mockPrisma = {
    kindleDevice: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    kindleSendAttempt: {
      create: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
  };

  const mockStorageProvider = {
    download: jest.fn(),
    getProviderType: jest.fn().mockReturnValue('local'),
  };

  const mockEmailProvider = {
    sendWithAttachment: jest.fn(),
    getProviderType: jest.fn().mockReturnValue('console'),
  };

  const mockPersonalizationService = {
    personalize: jest.fn(),
  };

  const mockEncryption = {
    encrypt: jest.fn().mockResolvedValue('encrypted'),
    decrypt: jest.fn().mockResolvedValue(null),
  };
  const mockDigitalProducts = {
    gateDelivery: jest.fn(),
    buildMemberFile: jest.fn(),
  };
  const mockDownloadLog = { record: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        KindleService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: STORAGE_PROVIDER, useValue: mockStorageProvider },
        { provide: EMAIL_PROVIDER, useValue: mockEmailProvider },
        {
          provide: PersonalizationService,
          useValue: mockPersonalizationService,
        },
        {
          provide: SettingsService,
          useValue: { getEffective: jest.fn().mockResolvedValue('') },
        },
        { provide: EncryptionService, useValue: mockEncryption },
        { provide: DigitalProductsService, useValue: mockDigitalProducts },
        { provide: DownloadLogService, useValue: mockDownloadLog },
      ],
    }).compile();

    service = module.get<KindleService>(KindleService);
    prisma = module.get(PrismaService);
    storageProvider = mockStorageProvider;
    emailProvider = mockEmailProvider;
    personalizationService = mockPersonalizationService;

    jest.clearAllMocks();
  });

  describe('addDevice', () => {
    const userId = 'user-123';
    const dto = {
      friendlyName: 'My Kindle',
      kindleEmail: 'user_test@kindle.com',
      isDefault: true,
    };

    it('should add a Kindle device successfully', async () => {
      const mockDevice = {
        id: 'device-123',
        user_id: userId,
        friendly_name: 'My Kindle',
        kindle_email: 'user_test@kindle.com',
        is_default: true,
        last_used_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      };

      prisma.kindleDevice.findMany.mockResolvedValue([]);
      prisma.kindleDevice.count.mockResolvedValue(0);
      prisma.kindleDevice.updateMany.mockResolvedValue({ count: 0 });
      prisma.kindleDevice.create.mockResolvedValue(mockDevice);

      const result = await service.addDevice(userId, dto);

      expect(result).toBeDefined();
      expect(result.friendlyName).toBe('My Kindle');
      expect(result.kindleEmail).toBe('user_test@kindle.com');
    });

    it('dual-writes the plaintext and encrypted email', async () => {
      prisma.kindleDevice.findMany.mockResolvedValue([]);
      prisma.kindleDevice.count.mockResolvedValue(0);
      prisma.kindleDevice.updateMany.mockResolvedValue({ count: 0 });
      prisma.kindleDevice.create.mockResolvedValue({
        id: 'd',
        user_id: userId,
        friendly_name: 'My Kindle',
        kindle_email: 'user_test@kindle.com',
        kindle_email_enc: 'encrypted',
        is_default: true,
        last_used_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      });

      await service.addDevice(userId, {
        ...dto,
        kindleEmail: 'User_Test@Kindle.com',
      });

      expect(prisma.kindleDevice.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          kindle_email: 'user_test@kindle.com',
          kindle_email_enc: 'encrypted',
        }),
      });
    });

    it('detects a duplicate via the encrypted column even when plaintext is gone', async () => {
      mockEncryption.decrypt.mockResolvedValueOnce('user_test@kindle.com');
      prisma.kindleDevice.findMany.mockResolvedValue([
        { id: 'x', kindle_email: null, kindle_email_enc: 'cipher' },
      ]);

      await expect(service.addDevice(userId, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('reads the encrypted email first and falls back to plaintext for un-backfilled rows', async () => {
      mockEncryption.decrypt.mockImplementation(async (v: string) =>
        v === 'cipher' ? 'enc@kindle.com' : null,
      );
      prisma.kindleDevice.findMany.mockResolvedValue([
        {
          id: 'a',
          user_id: userId,
          friendly_name: 'A',
          kindle_email: 'old@kindle.com',
          kindle_email_enc: 'cipher',
          is_default: true,
        },
        {
          id: 'b',
          user_id: userId,
          friendly_name: 'B',
          kindle_email: 'legacy@kindle.com',
          kindle_email_enc: null,
          is_default: false,
        },
      ]);

      const result = await service.getUserDevices(userId);

      expect(result.map((d) => d.kindleEmail)).toEqual([
        'enc@kindle.com',
        'legacy@kindle.com',
      ]);
      mockEncryption.decrypt.mockReset();
      mockEncryption.decrypt.mockResolvedValue(null);
    });

    it('should throw BadRequestException for invalid Kindle email', async () => {
      const invalidDto = { ...dto, kindleEmail: 'user@gmail.com' };

      await expect(service.addDevice(userId, invalidDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException for duplicate email', async () => {
      prisma.kindleDevice.findMany.mockResolvedValue([
        {
          id: 'existing-device',
          kindle_email: 'user_test@kindle.com',
          kindle_email_enc: null,
        },
      ]);

      await expect(service.addDevice(userId, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should set first device as default', async () => {
      const dtoWithoutDefault = { ...dto, isDefault: undefined };
      const mockDevice = {
        id: 'device-123',
        user_id: userId,
        friendly_name: 'My Kindle',
        kindle_email: 'user_test@kindle.com',
        is_default: true,
        last_used_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      };

      prisma.kindleDevice.findMany.mockResolvedValue([]);
      prisma.kindleDevice.count.mockResolvedValue(0);
      prisma.kindleDevice.create.mockResolvedValue(mockDevice);

      const result = await service.addDevice(userId, dtoWithoutDefault);

      expect(result.isDefault).toBe(true);
    });
  });

  describe('getUserDevices', () => {
    it('should return all devices for a user', async () => {
      const mockDevices = [
        {
          id: 'device-1',
          user_id: 'user-123',
          friendly_name: 'Kindle 1',
          kindle_email: 'user1@kindle.com',
          is_default: true,
          last_used_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
        {
          id: 'device-2',
          user_id: 'user-123',
          friendly_name: 'Kindle 2',
          kindle_email: 'user2@kindle.com',
          is_default: false,
          last_used_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      prisma.kindleDevice.findMany.mockResolvedValue(mockDevices);

      const result = await service.getUserDevices('user-123');

      expect(result).toHaveLength(2);
    });
  });

  describe('getDevice', () => {
    it('should return a device by id', async () => {
      const mockDevice = {
        id: 'device-123',
        user_id: 'user-123',
        friendly_name: 'My Kindle',
        kindle_email: 'user@kindle.com',
        is_default: true,
        last_used_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      };

      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);

      const result = await service.getDevice('device-123', 'user-123');

      expect(result.id).toBe('device-123');
    });

    it('should throw NotFoundException if device not found', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(null);

      await expect(
        service.getDevice('non-existent', 'user-123'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateDevice', () => {
    it('should update a device', async () => {
      const mockDevice = {
        id: 'device-123',
        user_id: 'user-123',
        friendly_name: 'My Kindle',
        kindle_email: 'user@kindle.com',
        is_default: false,
        last_used_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      };

      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      prisma.kindleDevice.updateMany.mockResolvedValue({ count: 1 });
      prisma.kindleDevice.update.mockResolvedValue({
        ...mockDevice,
        friendly_name: 'Updated Name',
        is_default: true,
      });

      const result = await service.updateDevice('device-123', 'user-123', {
        friendlyName: 'Updated Name',
        isDefault: true,
      });

      expect(result.friendlyName).toBe('Updated Name');
      expect(result.isDefault).toBe(true);
    });
  });

  describe('deleteDevice', () => {
    it('should delete a device', async () => {
      const mockDevice = {
        id: 'device-123',
        user_id: 'user-123',
        is_default: false,
        friendly_name: 'My Kindle',
      };

      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      prisma.kindleDevice.delete.mockResolvedValue(mockDevice);

      await service.deleteDevice('device-123', 'user-123');

      expect(prisma.kindleDevice.delete).toHaveBeenCalledWith({
        where: { id: 'device-123' },
      });
    });

    it('should promote another device to default when deleting default', async () => {
      const defaultDevice = {
        id: 'device-123',
        user_id: 'user-123',
        is_default: true,
        friendly_name: 'Default Kindle',
      };
      const nextDevice = {
        id: 'device-456',
        user_id: 'user-123',
        is_default: false,
      };

      prisma.kindleDevice.findFirst
        .mockResolvedValueOnce(defaultDevice)
        .mockResolvedValueOnce(nextDevice);
      prisma.kindleDevice.delete.mockResolvedValue(defaultDevice);
      prisma.kindleDevice.update.mockResolvedValue({
        ...nextDevice,
        is_default: true,
      });

      await service.deleteDevice('device-123', 'user-123');

      expect(prisma.kindleDevice.update).toHaveBeenCalledWith({
        where: { id: 'device-456' },
        data: { is_default: true },
      });
    });
  });

  describe('sendToKindle', () => {
    const userId = 'user-123';
    const file = {
      id: 'file-123',
      format: 'epub',
      file_id: 'path/book.epub',
      personalization_enabled: false,
      product: { id: 'product-1', title: 'Test Book' },
    };
    const target = {
      userId,
      productId: 'product-1',
      productCap: null,
      fileId: 'file-123',
      format: 'epub',
      channel: 'kindle',
    };
    const built = {
      buffer: Buffer.from('epub content'),
      filename: 'Test Book.epub',
      contentType: 'application/epub+zip',
    };
    const mockDevice = {
      id: 'device-123',
      kindle_email: 'user@kindle.com',
      is_default: true,
    };

    beforeEach(() => {
      mockDigitalProducts.gateDelivery.mockResolvedValue({
        file,
        product: file.product,
        entitlement: { order_id: 'o1', granted_at: new Date() },
        target,
      });
      mockDigitalProducts.buildMemberFile.mockResolvedValue(built);
    });

    it('sends via the default device, gated as the kindle channel, and logs success', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      prisma.kindleDevice.update.mockResolvedValue(mockDevice);
      emailProvider.sendWithAttachment.mockResolvedValue({
        success: true,
        messageId: 'msg-123',
      });

      const result = await service.sendToKindle(
        userId,
        { fileId: 'file-123' },
        { ip: '1.2.3.4' },
      );

      expect(mockDigitalProducts.gateDelivery).toHaveBeenCalledWith(
        userId,
        'file-123',
        'kindle',
        { ip: '1.2.3.4' },
      );
      expect(result.success).toBe(true);
      expect(result.kindleEmail).toBe('user@kindle.com');
      expect(emailProvider.sendWithAttachment).toHaveBeenCalledWith(
        expect.objectContaining({
          attachments: [
            expect.objectContaining({ filename: 'Test Book.epub' }),
          ],
        }),
      );
      expect(mockDownloadLog.record).toHaveBeenCalledWith(target, true, null, {
        ip: '1.2.3.4',
      });
    });

    it('sends to a specified Kindle email', async () => {
      emailProvider.sendWithAttachment.mockResolvedValue({ success: true });
      const result = await service.sendToKindle(userId, {
        fileId: 'file-123',
        kindleEmail: 'other@kindle.com',
      });
      expect(result.kindleEmail).toBe('other@kindle.com');
    });

    it('is refused (nothing built or sent) when the gate refuses: not entitled / rate limited', async () => {
      mockDigitalProducts.gateDelivery.mockRejectedValue(
        new ForbiddenException('You do not have access to this title'),
      );

      await expect(
        service.sendToKindle(userId, { fileId: 'file-123' }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockDigitalProducts.buildMemberFile).not.toHaveBeenCalled();
      expect(emailProvider.sendWithAttachment).not.toHaveBeenCalled();
    });

    it('has no download-count limit: repeat sends keep succeeding while the gate allows', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      emailProvider.sendWithAttachment.mockResolvedValue({ success: true });
      for (let i = 0; i < 25; i++) {
        await expect(
          service.sendToKindle(userId, { fileId: 'file-123' }),
        ).resolves.toMatchObject({ success: true });
      }
    });

    it('throws BadRequestException if no Kindle specified and no default', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(null);
      await expect(
        service.sendToKindle(userId, { fileId: 'file-123' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('logs a failure (not a success) when the email provider fails', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      emailProvider.sendWithAttachment.mockResolvedValue({
        success: false,
        error: 'smtp down',
      });

      const result = await service.sendToKindle(userId, { fileId: 'file-123' });

      expect(result.success).toBe(false);
      expect(mockDownloadLog.record).toHaveBeenCalledWith(
        target,
        false,
        'email_failed',
        {},
      );
      expect(mockDownloadLog.record).not.toHaveBeenCalledWith(
        target,
        true,
        null,
        expect.anything(),
      );
    });

    it('builds the file for the authenticated user (account-name personalisation lives in the shared builder)', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      emailProvider.sendWithAttachment.mockResolvedValue({ success: true });
      await service.sendToKindle(userId, { fileId: 'file-123' });
      expect(mockDigitalProducts.buildMemberFile).toHaveBeenCalledWith(
        userId,
        expect.anything(),
        expect.anything(),
      );
    });

    it('refuses to email a (personalised) buffer over 16 MB and logs it as failed', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      mockDigitalProducts.buildMemberFile.mockResolvedValue({
        ...built,
        buffer: Buffer.alloc(16 * 1024 * 1024 + 1),
      });

      await expect(
        service.sendToKindle(userId, { fileId: 'file-123' }),
      ).rejects.toThrow(BadRequestException);
      expect(emailProvider.sendWithAttachment).not.toHaveBeenCalled();
      expect(mockDownloadLog.record).toHaveBeenCalledWith(
        target,
        false,
        'too_large',
        {},
      );
    });

    it('rejects formats Kindle cannot take', async () => {
      mockDigitalProducts.gateDelivery.mockResolvedValue({
        file: { ...file, format: 'mobi' },
        product: file.product,
        entitlement: {},
        target,
      });
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      await expect(
        service.sendToKindle(userId, { fileId: 'file-123' }),
      ).rejects.toThrow(BadRequestException);
    });

    describe('idempotency (requestId)', () => {
      const dto = { fileId: 'file-123', requestId: 'req-12345678' };
      const attempts = () => prisma.kindleSendAttempt;
      const stored = {
        success: true,
        message: 'ok',
        kindleEmail: 'user@kindle.com',
        productName: 'Test Book',
        format: 'epub',
      };

      beforeEach(() => {
        prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
        emailProvider.sendWithAttachment.mockResolvedValue({ success: true });
        attempts().create.mockResolvedValue({ id: 'att-1' });
        attempts().update.mockResolvedValue({});
      });

      it('claims the request, sends once and stores the outcome', async () => {
        const res = await service.sendToKindle(userId, dto);

        expect(res.success).toBe(true);
        expect(attempts().create).toHaveBeenCalledWith({
          data: {
            user_id: userId,
            digital_file_id: 'file-123',
            request_id: 'req-12345678',
            status: 'sending',
          },
        });
        expect(attempts().update).toHaveBeenCalledWith({
          where: { id: 'att-1' },
          data: {
            status: 'sent',
            result: expect.objectContaining({ success: true }),
          },
        });
      });

      it('a repeated requestId returns the stored outcome: no second email, gate or log row', async () => {
        attempts().create.mockRejectedValue({ code: 'P2002' });
        attempts().findUnique.mockResolvedValue({
          id: 'att-1',
          status: 'sent',
          attempts: 1,
          result: stored,
        });

        const res = await service.sendToKindle(userId, dto);

        expect(res).toEqual(stored);
        expect(emailProvider.sendWithAttachment).not.toHaveBeenCalled();
        expect(mockDigitalProducts.gateDelivery).not.toHaveBeenCalled();
        expect(mockDownloadLog.record).not.toHaveBeenCalled();
      });

      it('refuses (409) while the same request is still sending', async () => {
        attempts().create.mockRejectedValue({ code: 'P2002' });
        attempts().findUnique.mockResolvedValue({
          id: 'att-1',
          status: 'sending',
          attempts: 1,
          result: null,
        });
        attempts().updateMany.mockResolvedValue({ count: 0 });

        await expect(service.sendToKindle(userId, dto)).rejects.toThrow(
          ConflictException,
        );
        expect(emailProvider.sendWithAttachment).not.toHaveBeenCalled();
      });

      it('a failed attempt can be retried (atomic re-claim) and then succeeds', async () => {
        attempts().create.mockRejectedValue({ code: 'P2002' });
        attempts().findUnique.mockResolvedValue({
          id: 'att-1',
          status: 'failed',
          attempts: 1,
          result: null,
        });
        attempts().updateMany.mockResolvedValue({ count: 1 });

        const res = await service.sendToKindle(userId, dto);

        expect(res.success).toBe(true);
        expect(attempts().updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: { status: 'sending', attempts: { increment: 1 } },
          }),
        );
        expect(emailProvider.sendWithAttachment).toHaveBeenCalledTimes(1);
      });

      it('two concurrent retries: only the caller that wins the re-claim sends', async () => {
        attempts().create.mockRejectedValue({ code: 'P2002' });
        attempts().findUnique.mockResolvedValue({
          id: 'att-1',
          status: 'failed',
          attempts: 1,
          result: null,
        });
        attempts()
          .updateMany.mockResolvedValueOnce({ count: 1 })
          .mockResolvedValueOnce({ count: 0 });

        const results = await Promise.allSettled([
          service.sendToKindle(userId, dto),
          service.sendToKindle(userId, dto),
        ]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
        expect(emailProvider.sendWithAttachment).toHaveBeenCalledTimes(1);
      });

      it('gives up with 429 after the maximum number of attempts', async () => {
        attempts().create.mockRejectedValue({ code: 'P2002' });
        attempts().findUnique.mockResolvedValue({
          id: 'att-1',
          status: 'failed',
          attempts: 3,
          result: null,
        });

        await expect(service.sendToKindle(userId, dto)).rejects.toMatchObject({
          status: 429,
        });
        expect(emailProvider.sendWithAttachment).not.toHaveBeenCalled();
      });

      it('marks the attempt failed (retryable) when the email provider fails', async () => {
        emailProvider.sendWithAttachment.mockResolvedValue({
          success: false,
          error: 'smtp down',
        });

        const res = await service.sendToKindle(userId, dto);

        expect(res.success).toBe(false);
        expect(attempts().update).toHaveBeenCalledWith({
          where: { id: 'att-1' },
          data: {
            status: 'failed',
            result: expect.objectContaining({ success: false }),
          },
        });
      });

      it('marks the attempt failed when the gate refuses, and rethrows', async () => {
        mockDigitalProducts.gateDelivery.mockRejectedValue(
          new ForbiddenException('nope'),
        );

        await expect(service.sendToKindle(userId, dto)).rejects.toThrow(
          ForbiddenException,
        );
        expect(attempts().update).toHaveBeenCalledWith({
          where: { id: 'att-1' },
          data: { status: 'failed', result: undefined },
        });
      });

      it('without a requestId nothing is recorded in kindle_send_attempts', async () => {
        await service.sendToKindle(userId, { fileId: 'file-123' });
        expect(attempts().create).not.toHaveBeenCalled();
      });
    });
  });
});
