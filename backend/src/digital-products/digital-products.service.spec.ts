import { Test, TestingModule } from '@nestjs/testing';
import { DigitalProductsService } from './digital-products.service';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_PROVIDER } from '../storage';
import { PersonalizationService } from './personalization.service';
import { EncryptionService } from '../encryption/encryption.service';
import { NotFoundException, BadRequestException, ForbiddenException, HttpException } from '@nestjs/common';
import { FileFormat } from './dto/digital-product.dto';
import { EntitlementsService } from './entitlements.service';
import { DownloadLogService } from './download-log.service';
import { SettingsService } from '../settings/settings.service';
import { AuditLogService } from '../audit/audit.service';

describe('DigitalProductsService', () => {
  let service: DigitalProductsService;
  let prisma: any;
  let storageProvider: any;
  let personalizationService: any;

  const mockEntitlements = {
    authorizeFile: jest.fn(),
    listLibrary: jest.fn(),
  };
  const mockSettings = { getEffective: jest.fn() };
  const mockAudit = { log: jest.fn() };

  const mockPrisma = {
    product: {
      findUnique: jest.fn(),
    },
    user: { findUnique: jest.fn() },
    digitalDownloadLog: {
      create: jest.fn(),
      count: jest.fn(),
    },
    digitalProductFile: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    order: {
      findUnique: jest.fn(),
    },
  };

  const mockStorageProvider = {
    upload: jest.fn(),
    download: jest.fn(),
    delete: jest.fn(),
    exists: jest.fn(),
    getUrl: jest.fn(),
    getMetadata: jest.fn(),
    getProviderType: jest.fn().mockReturnValue('local'),
  };

  const mockPersonalizationService = {
    personalize: jest.fn(),
  };

  const mockEncryptionService = {
    encrypt: jest.fn().mockResolvedValue('encrypted'),
    decrypt: jest.fn().mockResolvedValue(null),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DigitalProductsService,
        DownloadLogService,
        { provide: EntitlementsService, useValue: mockEntitlements },
        { provide: SettingsService, useValue: mockSettings },
        { provide: AuditLogService, useValue: mockAudit },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: STORAGE_PROVIDER, useValue: mockStorageProvider },
        { provide: PersonalizationService, useValue: mockPersonalizationService },
        { provide: EncryptionService, useValue: mockEncryptionService },
      ],
    }).compile();

    service = module.get<DigitalProductsService>(DigitalProductsService);
    prisma = module.get(PrismaService);
    storageProvider = mockStorageProvider;
    personalizationService = mockPersonalizationService;

    // Reset all mocks
    jest.resetAllMocks();
    mockStorageProvider.getProviderType.mockReturnValue('local');
    mockEncryptionService.encrypt.mockResolvedValue('encrypted');
    mockEncryptionService.decrypt.mockResolvedValue(null);
    mockSettings.getEffective.mockResolvedValue(undefined);
    mockPrisma.digitalDownloadLog.create.mockResolvedValue({});
    mockPrisma.digitalDownloadLog.count.mockResolvedValue(0);
  });

  describe('uploadDigitalFile', () => {
    const dto = {
      productId: 'product-123',
      format: FileFormat.EPUB,
      personalizationEnabled: true,
    };
    const fileBuffer = Buffer.from('test file content');
    const filename = 'book.epub';

    it('should upload a digital file successfully', async () => {
      const mockProduct = { id: 'product-123', product_type: 'digital' };
      const mockCreatedFile = {
        id: 'file-123',
        product_id: 'product-123',
        format: 'epub',
        file_id: 'digital-products/product-123/epub/123-book.epub',
        personalization_enabled: true,
        max_downloads: 5,
        created_at: new Date(),
        updated_at: new Date(),
      };

      prisma.product.findUnique.mockResolvedValue(mockProduct);
      prisma.digitalProductFile.findUnique.mockResolvedValue(null);
      storageProvider.upload.mockResolvedValue('digital-products/product-123/epub/123-book.epub');
      prisma.digitalProductFile.create.mockResolvedValue(mockCreatedFile);

      const result = await service.uploadDigitalFile(dto, fileBuffer, filename);

      expect(result).toBeDefined();
      expect(result.productId).toBe('product-123');
      expect(result.format).toBe('epub');
      expect(storageProvider.upload).toHaveBeenCalled();
    });

    it('should throw NotFoundException if product not found', async () => {
      prisma.product.findUnique.mockResolvedValue(null);

      await expect(service.uploadDigitalFile(dto, fileBuffer, filename))
        .rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException if product is not digital', async () => {
      prisma.product.findUnique.mockResolvedValue({ id: 'product-123', product_type: 'physical' });

      await expect(service.uploadDigitalFile(dto, fileBuffer, filename))
        .rejects.toThrow(BadRequestException);
    });

    it('should replace an existing file when the same format is uploaded again', async () => {
      const existingFile = {
        id: 'existing-file',
        product_id: 'product-123',
        format: 'epub',
        file_id: 'old-path.epub',
        personalization_enabled: true,
        max_downloads: 5,
        personalization_tested: true,
        created_at: new Date(),
        updated_at: new Date(),
      };
      const updatedFile = { ...existingFile, file_id: 'new-path.epub', personalization_tested: false };

      prisma.product.findUnique.mockResolvedValue({ id: 'product-123', product_type: 'digital' });
      prisma.digitalProductFile.findUnique.mockResolvedValue(existingFile);
      storageProvider.upload.mockResolvedValue('new-path.epub');
      prisma.digitalProductFile.update.mockResolvedValue(updatedFile);

      const result = await service.uploadDigitalFile(dto, fileBuffer, filename);

      expect(prisma.digitalProductFile.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'existing-file' } }),
      );
      expect(prisma.digitalProductFile.create).not.toHaveBeenCalled();
      expect(result.format).toBe('epub');
    });

    it('should throw BadRequestException if file extension does not match format', async () => {
      prisma.product.findUnique.mockResolvedValue({ id: 'product-123', product_type: 'digital' });
      prisma.digitalProductFile.findUnique.mockResolvedValue(null);

      await expect(service.uploadDigitalFile(dto, fileBuffer, 'book.pdf'))
        .rejects.toThrow(BadRequestException);
    });
  });

  describe('getProductFiles', () => {
    it('should return all files for a product', async () => {
      const mockFiles = [
        { id: 'file-1', product_id: 'product-123', format: 'epub', file_id: 'path/file.epub', personalization_enabled: true, max_downloads: 5, created_at: new Date(), updated_at: new Date() },
        { id: 'file-2', product_id: 'product-123', format: 'pdf', file_id: 'path/file.pdf', personalization_enabled: false, max_downloads: 3, created_at: new Date(), updated_at: new Date() },
      ];

      prisma.digitalProductFile.findMany.mockResolvedValue(mockFiles);

      const result = await service.getProductFiles('product-123');

      expect(result).toHaveLength(2);
      expect(prisma.digitalProductFile.findMany).toHaveBeenCalledWith({
        where: { product_id: 'product-123' },
        orderBy: { format: 'asc' },
      });
    });
  });

  describe('getDigitalFile', () => {
    it('should return a digital file by id', async () => {
      const mockFile = {
        id: 'file-123',
        product_id: 'product-123',
        format: 'epub',
        file_id: 'path/file.epub',
        personalization_enabled: true,
        max_downloads: 5,
        created_at: new Date(),
        updated_at: new Date(),
      };

      prisma.digitalProductFile.findUnique.mockResolvedValue(mockFile);

      const result = await service.getDigitalFile('file-123');

      expect(result).toBeDefined();
      expect(result.id).toBe('file-123');
    });

    it('should throw NotFoundException if file not found', async () => {
      prisma.digitalProductFile.findUnique.mockResolvedValue(null);

      await expect(service.getDigitalFile('non-existent'))
        .rejects.toThrow(NotFoundException);
    });
  });

  describe('updateDigitalFile', () => {
    it('should update a digital file', async () => {
      const mockFile = {
        id: 'file-123',
        product_id: 'product-123',
        format: 'epub',
        file_id: 'path/file.epub',
        personalization_enabled: false,
        max_downloads: 5,
        created_at: new Date(),
        updated_at: new Date(),
      };

      prisma.digitalProductFile.findUnique.mockResolvedValue(mockFile);
      prisma.digitalProductFile.update.mockResolvedValue({
        ...mockFile,
        personalization_enabled: true,
      });

      const result = await service.updateDigitalFile('file-123', {
        personalizationEnabled: true,
      });

      expect(result.personalizationEnabled).toBe(true);
    });

    it('should throw NotFoundException if file not found', async () => {
      prisma.digitalProductFile.findUnique.mockResolvedValue(null);

      await expect(service.updateDigitalFile('non-existent', {}))
        .rejects.toThrow(NotFoundException);
    });
  });

  describe('deleteDigitalFile', () => {
    it('should delete a digital file', async () => {
      const mockFile = { id: 'file-123', file_id: 'path/file.epub' };

      prisma.digitalProductFile.findUnique.mockResolvedValue(mockFile);
      storageProvider.delete.mockResolvedValue(undefined);
      prisma.digitalProductFile.delete.mockResolvedValue(mockFile);

      await service.deleteDigitalFile('file-123');

      expect(storageProvider.delete).toHaveBeenCalledWith('path/file.epub');
      expect(prisma.digitalProductFile.delete).toHaveBeenCalledWith({ where: { id: 'file-123' } });
    });

    it('should throw NotFoundException if file not found', async () => {
      prisma.digitalProductFile.findUnique.mockResolvedValue(null);

      await expect(service.deleteDigitalFile('non-existent'))
        .rejects.toThrow(NotFoundException);
    });
  });

  describe('downloadForMember (permanent library)', () => {
    const file = {
      id: 'file-123',
      format: 'epub',
      file_id: 'path/file.epub',
      personalization_enabled: false,
      product_id: 'product-123',
      product: { id: 'product-123', title: 'Test Book' },
    };
    const product = { id: 'product-123', title: 'Test Book', digital_download_cap: null };
    const entitlement = { id: 'ent-1', order_id: 'order-1', granted_at: new Date('2026-01-02') };
    const ctx = { ip: '203.0.113.9', userAgent: 'jest' };

    const allow = () =>
      mockEntitlements.authorizeFile.mockResolvedValue({ file, product, entitlement });

    it('delivers an entitled file and writes a success log row', async () => {
      const buf = Buffer.from('epub content');
      allow();
      storageProvider.download.mockResolvedValue(buf);

      const result = await service.downloadForMember('user-1', 'file-123', ctx);

      expect(result.buffer).toEqual(buf);
      expect(result.filename).toBe('Test Book.epub');
      expect(result.contentType).toBe('application/epub+zip');
      expect(mockPrisma.digitalDownloadLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          user_id: 'user-1',
          product_id: 'product-123',
          channel: 'download',
          success: true,
          failure_reason: null,
          user_agent: 'jest',
        }),
      });
      // IP is stored only as a hash
      const row = mockPrisma.digitalDownloadLog.create.mock.calls[0][0].data;
      expect(row.ip_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(row)).not.toContain('203.0.113.9');
    });

    it('refuses (403) and logs when the member is not entitled', async () => {
      mockEntitlements.authorizeFile.mockResolvedValue({ file, product, entitlement: null });

      await expect(service.downloadForMember('user-1', 'file-123', ctx)).rejects.toThrow(ForbiddenException);
      expect(storageProvider.download).not.toHaveBeenCalled();
      expect(mockPrisma.digitalDownloadLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ success: false, failure_reason: 'not_entitled' }),
      });
    });

    it('has no download-count limit: the 50th download still succeeds under the daily limit', async () => {
      allow();
      storageProvider.download.mockResolvedValue(Buffer.from('x'));
      // lifetime successes are huge, but only the rolling-24h count matters (no cap set)
      mockPrisma.digitalDownloadLog.count.mockImplementation(async (args: any) =>
        args.where.created_at ? 2 : 50,
      );

      await expect(service.downloadForMember('user-1', 'file-123', ctx)).resolves.toBeDefined();
    });

    it('rate-limits at the default of 10/day with a 429, logs the refusal and raises one audit event', async () => {
      allow();
      mockPrisma.digitalDownloadLog.count.mockImplementation(async (args: any) => {
        if (args.where.failure_reason === 'rate_limited') return 0;
        return 10; // 10 successes in the last 24h
      });

      let err: any;
      try {
        await service.downloadForMember('user-1', 'file-123', ctx);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(429);
      expect(storageProvider.download).not.toHaveBeenCalled();
      expect(mockPrisma.digitalDownloadLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ success: false, failure_reason: 'rate_limited' }),
      });
      expect(mockAudit.log).toHaveBeenCalledWith(
        expect.objectContaining({ event_type: 'digital.rate_limited', user_id: 'user-1', resource_id: 'product-123' }),
      );
    });

    it('does not repeat the audit event for later refusals in the same window', async () => {
      allow();
      mockPrisma.digitalDownloadLog.count.mockResolvedValue(10);

      await expect(service.downloadForMember('user-1', 'file-123', ctx)).rejects.toThrow(HttpException);
      expect(mockAudit.log).not.toHaveBeenCalled();
    });

    it('honours a configured daily limit', async () => {
      allow();
      storageProvider.download.mockResolvedValue(Buffer.from('x'));
      mockSettings.getEffective.mockResolvedValue('3');
      mockPrisma.digitalDownloadLog.count.mockResolvedValue(5);

      await expect(service.downloadForMember('user-1', 'file-123', ctx)).rejects.toThrow(HttpException);

      mockPrisma.digitalDownloadLog.count.mockResolvedValue(2);
      await expect(service.downloadForMember('user-1', 'file-123', ctx)).resolves.toBeDefined();
    });

    it('enforces the optional per-product cap with a 403', async () => {
      mockEntitlements.authorizeFile.mockResolvedValue({
        file,
        product: { ...product, digital_download_cap: 3 },
        entitlement,
      });
      mockPrisma.digitalDownloadLog.count.mockResolvedValue(3);

      let err: any;
      try {
        await service.downloadForMember('user-1', 'file-123', ctx);
      } catch (e) {
        err = e;
      }
      expect(err.getStatus()).toBe(403);
      expect(mockPrisma.digitalDownloadLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ failure_reason: 'cap_reached' }),
      });
    });

    it('stamps personalised copies with the authenticated account name, not a request value', async () => {
      mockEntitlements.authorizeFile.mockResolvedValue({
        file: { ...file, personalization_enabled: true },
        product,
        entitlement,
      });
      storageProvider.download.mockResolvedValue(Buffer.from('orig'));
      personalizationService.personalize.mockResolvedValue(Buffer.from('stamped'));
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'a@example.com',
        first_name_enc: 'f',
        last_name_enc: 'l',
      });
      mockEncryptionService.decrypt.mockImplementation(async (v: string) => (v === 'f' ? 'Ada' : 'Lovelace'));
      mockPrisma.order.findUnique.mockResolvedValue({ order_number: 'ORD-001' });

      const result = await service.downloadForMember('user-1', 'file-123', {
        ...ctx,
        // @ts-expect-error — a hostile query-style value must be ignored
        customerName: 'Mallory',
      });

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'user-1' } });
      expect(personalizationService.personalize).toHaveBeenCalledWith(
        expect.any(Buffer),
        'epub',
        expect.objectContaining({ customerName: 'Ada Lovelace', orderNumber: 'ORD-001' }),
      );
      expect(result.buffer).toEqual(Buffer.from('stamped'));
    });

    it('logs a delivery failure when storage throws', async () => {
      allow();
      storageProvider.download.mockRejectedValue(new Error('boom'));

      await expect(service.downloadForMember('user-1', 'file-123', ctx)).rejects.toThrow('boom');
      expect(mockPrisma.digitalDownloadLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ success: false, failure_reason: 'delivery_failed' }),
      });
    });
  });
});
