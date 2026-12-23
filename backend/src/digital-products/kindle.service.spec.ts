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
import { NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';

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
    digitalDownload: {
      findUnique: jest.fn(),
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

  const mockDigitalProducts = { gateDelivery: jest.fn(), buildMemberFile: jest.fn() };
  const mockDownloadLog = { record: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        KindleService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: STORAGE_PROVIDER, useValue: mockStorageProvider },
        { provide: EMAIL_PROVIDER, useValue: mockEmailProvider },
        { provide: PersonalizationService, useValue: mockPersonalizationService },
        { provide: SettingsService, useValue: { getEffective: jest.fn().mockResolvedValue('') } },
        { provide: EncryptionService, useValue: { encrypt: jest.fn().mockResolvedValue('encrypted'), decrypt: jest.fn().mockResolvedValue(null) } },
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

      prisma.kindleDevice.findFirst.mockResolvedValue(null);
      prisma.kindleDevice.count.mockResolvedValue(0);
      prisma.kindleDevice.updateMany.mockResolvedValue({ count: 0 });
      prisma.kindleDevice.create.mockResolvedValue(mockDevice);

      const result = await service.addDevice(userId, dto);

      expect(result).toBeDefined();
      expect(result.friendlyName).toBe('My Kindle');
      expect(result.kindleEmail).toBe('user_test@kindle.com');
    });

    it('should throw BadRequestException for invalid Kindle email', async () => {
      const invalidDto = { ...dto, kindleEmail: 'user@gmail.com' };

      await expect(service.addDevice(userId, invalidDto))
        .rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException for duplicate email', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue({ id: 'existing-device' });

      await expect(service.addDevice(userId, dto))
        .rejects.toThrow(BadRequestException);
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

      prisma.kindleDevice.findFirst.mockResolvedValue(null);
      prisma.kindleDevice.count.mockResolvedValue(0);
      prisma.kindleDevice.create.mockResolvedValue(mockDevice);

      const result = await service.addDevice(userId, dtoWithoutDefault);

      expect(result.isDefault).toBe(true);
    });
  });

  describe('getUserDevices', () => {
    it('should return all devices for a user', async () => {
      const mockDevices = [
        { id: 'device-1', user_id: 'user-123', friendly_name: 'Kindle 1', kindle_email: 'user1@kindle.com', is_default: true, last_used_at: null, created_at: new Date(), updated_at: new Date() },
        { id: 'device-2', user_id: 'user-123', friendly_name: 'Kindle 2', kindle_email: 'user2@kindle.com', is_default: false, last_used_at: null, created_at: new Date(), updated_at: new Date() },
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

      await expect(service.getDevice('non-existent', 'user-123'))
        .rejects.toThrow(NotFoundException);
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
      prisma.kindleDevice.update.mockResolvedValue({ ...nextDevice, is_default: true });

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
    const target = { userId, productId: 'product-1', productCap: null, fileId: 'file-123', format: 'epub', channel: 'kindle' };
    const built = { buffer: Buffer.from('epub content'), filename: 'Test Book.epub', contentType: 'application/epub+zip' };
    const mockDevice = { id: 'device-123', kindle_email: 'user@kindle.com', is_default: true };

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
      emailProvider.sendWithAttachment.mockResolvedValue({ success: true, messageId: 'msg-123' });

      const result = await service.sendToKindle(userId, { fileId: 'file-123' }, { ip: '1.2.3.4' });

      expect(mockDigitalProducts.gateDelivery).toHaveBeenCalledWith(userId, 'file-123', 'kindle', { ip: '1.2.3.4' });
      expect(result.success).toBe(true);
      expect(result.kindleEmail).toBe('user@kindle.com');
      expect(emailProvider.sendWithAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ attachments: [expect.objectContaining({ filename: 'Test Book.epub' })] }),
      );
      expect(mockDownloadLog.record).toHaveBeenCalledWith(target, true, null, { ip: '1.2.3.4' });
    });

    it('sends to a specified Kindle email', async () => {
      emailProvider.sendWithAttachment.mockResolvedValue({ success: true });
      const result = await service.sendToKindle(userId, { fileId: 'file-123', kindleEmail: 'other@kindle.com' });
      expect(result.kindleEmail).toBe('other@kindle.com');
    });

    it('is refused (nothing built or sent) when the gate refuses: not entitled / rate limited', async () => {
      mockDigitalProducts.gateDelivery.mockRejectedValue(new ForbiddenException('You do not have access to this title'));

      await expect(service.sendToKindle(userId, { fileId: 'file-123' })).rejects.toThrow(ForbiddenException);
      expect(mockDigitalProducts.buildMemberFile).not.toHaveBeenCalled();
      expect(emailProvider.sendWithAttachment).not.toHaveBeenCalled();
    });

    it('has no download-count limit: repeat sends keep succeeding while the gate allows', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      emailProvider.sendWithAttachment.mockResolvedValue({ success: true });
      for (let i = 0; i < 25; i++) {
        await expect(service.sendToKindle(userId, { fileId: 'file-123' })).resolves.toMatchObject({ success: true });
      }
    });

    it('throws BadRequestException if no Kindle specified and no default', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(null);
      await expect(service.sendToKindle(userId, { fileId: 'file-123' })).rejects.toThrow(BadRequestException);
    });

    it('logs a failure (not a success) when the email provider fails', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      emailProvider.sendWithAttachment.mockResolvedValue({ success: false, error: 'smtp down' });

      const result = await service.sendToKindle(userId, { fileId: 'file-123' });

      expect(result.success).toBe(false);
      expect(mockDownloadLog.record).toHaveBeenCalledWith(target, false, 'email_failed', {});
      expect(mockDownloadLog.record).not.toHaveBeenCalledWith(target, true, null, expect.anything());
    });

    it('builds the file for the authenticated user (account-name personalisation lives in the shared builder)', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      emailProvider.sendWithAttachment.mockResolvedValue({ success: true });
      await service.sendToKindle(userId, { fileId: 'file-123' });
      expect(mockDigitalProducts.buildMemberFile).toHaveBeenCalledWith(userId, expect.anything(), expect.anything());
    });

    it('refuses to email a (personalised) buffer over 16 MB and logs it as failed', async () => {
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      mockDigitalProducts.buildMemberFile.mockResolvedValue({ ...built, buffer: Buffer.alloc(16 * 1024 * 1024 + 1) });

      await expect(service.sendToKindle(userId, { fileId: 'file-123' })).rejects.toThrow(BadRequestException);
      expect(emailProvider.sendWithAttachment).not.toHaveBeenCalled();
      expect(mockDownloadLog.record).toHaveBeenCalledWith(target, false, 'too_large', {});
    });

    it('rejects formats Kindle cannot take', async () => {
      mockDigitalProducts.gateDelivery.mockResolvedValue({
        file: { ...file, format: 'mobi' }, product: file.product, entitlement: {}, target,
      });
      prisma.kindleDevice.findFirst.mockResolvedValue(mockDevice);
      await expect(service.sendToKindle(userId, { fileId: 'file-123' })).rejects.toThrow(BadRequestException);
    });
  });
});
