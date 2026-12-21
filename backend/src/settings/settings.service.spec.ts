import { Test, TestingModule } from '@nestjs/testing';
import { SettingsService, SETTINGS_CACHE_TTL_MS } from './settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { KEY_PROVIDER } from './key-provider.interface';
import { LocalKeyProvider } from './local-key.provider';

const TEST_KEY = 'a'.repeat(64);

const mockPrisma = {
  siteSettings: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    upsert: jest.fn(),
  },
};

const mockAudit = { log: jest.fn() };

describe('SettingsService', () => {
  let service: SettingsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SettingsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditLogService, useValue: mockAudit },
        { provide: KEY_PROVIDER, useValue: new LocalKeyProvider(TEST_KEY) },
      ],
    }).compile();
    service = module.get<SettingsService>(SettingsService);
  });

  describe('getAll', () => {
    it('returns plaintext values for normal keys', async () => {
      mockPrisma.siteSettings.findMany.mockResolvedValue([
        { key: 'general.site_title', value: 'My Site' },
      ]);
      const result = await service.getAll();
      expect(result['general.site_title']).toBe('My Site');
    });

    it('redacts _enc keys', async () => {
      mockPrisma.siteSettings.findMany.mockResolvedValue([
        { key: 'payment.stripe_secret_key_enc', value: 'someencryptedvalue' },
      ]);
      const result = await service.getAll();
      expect(result['payment.stripe_secret_key_enc']).toBe('••••••••');
    });
  });

  describe('set', () => {
    it('encrypts _enc keys before writing', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue(null);
      mockPrisma.siteSettings.upsert.mockResolvedValue({});

      await service.set({ 'payment.stripe_secret_key_enc': 'sk_test_abc' }, 'user-1');

      expect(mockPrisma.siteSettings.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            key: 'payment.stripe_secret_key_enc',
            value: expect.not.stringContaining('sk_test_abc'),
          }),
        }),
      );
    });

    it('preserves existing encrypted value when ••••••••  is submitted', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ value: 'encryptedOld' });

      await service.set({ 'payment.stripe_secret_key_enc': '••••••••' }, 'user-1');

      expect(mockPrisma.siteSettings.upsert).not.toHaveBeenCalled();
    });

    it('preserves existing encrypted value when empty string is submitted', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ value: 'encryptedOld' });

      await service.set({ 'payment.stripe_secret_key_enc': '' }, 'user-1');

      expect(mockPrisma.siteSettings.upsert).not.toHaveBeenCalled();
    });

    it('logs audit entry with redacted values for _enc keys', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue(null);
      mockPrisma.siteSettings.upsert.mockResolvedValue({});

      await service.set({ 'payment.stripe_secret_key_enc': 'sk_live_xyz' }, 'user-1');

      expect(mockAudit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          changes: expect.objectContaining({
            after: { 'payment.stripe_secret_key_enc': '••••••••' },
          }),
        }),
      );
    });

    it('logs plaintext value for non-encrypted keys', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue(null);
      mockPrisma.siteSettings.upsert.mockResolvedValue({});

      await service.set({ 'general.site_title': 'New Title' }, 'user-1');

      expect(mockAudit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          changes: expect.objectContaining({
            after: { 'general.site_title': 'New Title' },
          }),
        }),
      );
    });
  });

  describe('getEffective', () => {
    it('prefers DB value over env', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'general.site_title', value: 'DB Title' });
      process.env.SITE_TITLE = 'Env Title';

      const result = await service.getEffective('general.site_title');
      expect(result).toBe('DB Title');

      delete process.env.SITE_TITLE;
    });

    it('falls back to env when DB is empty', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue(null);
      process.env.SITE_TITLE = 'Env Title';

      const result = await service.getEffective('general.site_title');
      expect(result).toBe('Env Title');

      delete process.env.SITE_TITLE;
    });

    it('returns empty string when both DB and env are missing', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue(null);
      delete process.env.SITE_TITLE;

      const result = await service.getEffective('general.site_title');
      expect(result).toBe('');
    });
  });

  describe('read cache', () => {
    afterEach(() => jest.useRealTimers());

    it('serves repeat reads of a plain key from memory', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'general.site_title', value: 'A' });
      expect(await service.get('general.site_title')).toBe('A');
      expect(await service.get('general.site_title')).toBe('A');
      expect(mockPrisma.siteSettings.findUnique).toHaveBeenCalledTimes(1);
    });

    it('caches a missing key too', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue(null);
      expect(await service.get('general.tagline')).toBeNull();
      expect(await service.get('general.tagline')).toBeNull();
      expect(mockPrisma.siteSettings.findUnique).toHaveBeenCalledTimes(1);
    });

    it('re-reads after the TTL expires', async () => {
      jest.useFakeTimers();
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'k', value: 'A' });
      await service.get('k');
      jest.advanceTimersByTime(SETTINGS_CACHE_TTL_MS + 1);
      await service.get('k');
      expect(mockPrisma.siteSettings.findUnique).toHaveBeenCalledTimes(2);
    });

    it('is invalidated by set(), so the next read sees the new value', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'general.site_title', value: 'Old' });
      expect(await service.get('general.site_title')).toBe('Old');
      await service.set({ 'general.site_title': 'New' }, 'u1');
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'general.site_title', value: 'New' });
      expect(await service.get('general.site_title')).toBe('New');
    });

    it('is invalidated even when set() fails part-way', async () => {
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'a', value: 'Old' });
      await service.get('a');
      mockPrisma.siteSettings.upsert.mockRejectedValueOnce(new Error('db down'));
      await expect(service.set({ a: 'New' }, 'u1')).rejects.toThrow('db down');
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'a', value: 'New' });
      expect(await service.get('a')).toBe('New');
    });

    it('does not cache a read that was in flight when set() invalidated', async () => {
      let release!: (v: any) => void;
      mockPrisma.siteSettings.findUnique.mockImplementationOnce(
        () => new Promise((r) => { release = r; }), // slow pre-set read
      );
      const inFlight = service.get('general.site_title');
      await service.set({ 'general.site_title': 'New' }, 'u1'); // invalidates meanwhile
      release({ key: 'general.site_title', value: 'Old' });
      expect(await inFlight).toBe('Old'); // that caller still gets what it read
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'general.site_title', value: 'New' });
      expect(await service.get('general.site_title')).toBe('New'); // but it was not cached
    });

    it('never caches secrets (_enc keys)', async () => {
      const enc = await new LocalKeyProvider(TEST_KEY).encrypt('s3cret');
      mockPrisma.siteSettings.findUnique.mockResolvedValue({ key: 'x_enc', value: enc });
      expect(await service.get('x_enc')).toBe('s3cret');
      expect(await service.get('x_enc')).toBe('s3cret');
      expect(mockPrisma.siteSettings.findUnique).toHaveBeenCalledTimes(2);
    });
  });
});
