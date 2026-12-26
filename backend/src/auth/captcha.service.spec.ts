import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CaptchaService } from './captcha.service';
import { EncryptionModule } from '../encryption/encryption.module';
import { EncryptionService } from '../encryption/encryption.service';
import { GcpKeyProvider } from '../settings/gcp-key.provider';
import { LocalKeyProvider } from '../settings/local-key.provider';
import { PrismaService } from '../prisma/prisma.service';

const SEK = 'a'.repeat(64);

interface Opts {
  envSecret?: string | null;
  row?: string | null;
  decrypt?: jest.Mock;
}
function make({ envSecret = null, row = null, decrypt }: Opts = {}) {
  const prisma: any = {
    siteSettings: { findUnique: jest.fn().mockResolvedValue(row ? { value: row } : null) },
  };
  const config: any = {
    get: jest.fn((k: string, d?: string) => (k === 'TURNSTILE_SECRET_KEY' ? envSecret ?? undefined : d)),
  };
  const encryption: any = { decrypt: decrypt ?? jest.fn(async (v: string) => v) };
  return { svc: new CaptchaService(prisma, config, encryption), prisma, encryption };
}

describe('CaptchaService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });
  const respond = (success: boolean) =>
    (global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success }) }) as any);

  describe('getTurnstileSecret', () => {
    it('decrypts the DB secret via EncryptionService', async () => {
      const decrypt = jest.fn().mockResolvedValue('db-secret');
      const { svc, prisma } = make({ row: 'ciphertext', envSecret: 'env-secret', decrypt });
      expect(await svc.getTurnstileSecret()).toBe('db-secret');
      expect(prisma.siteSettings.findUnique).toHaveBeenCalledWith({
        where: { key: 'security.turnstile_secret_key_enc' },
      });
      expect(decrypt).toHaveBeenCalledWith('ciphertext');
    });

    it('falls back to TURNSTILE_SECRET_KEY when the DB setting is missing', async () => {
      const { svc, encryption } = make({ row: null, envSecret: 'env-secret' });
      expect(await svc.getTurnstileSecret()).toBe('env-secret');
      expect(encryption.decrypt).not.toHaveBeenCalled();
    });

    it('falls back to env when decryption yields nothing', async () => {
      const { svc } = make({ row: 'ct', envSecret: 'env-secret', decrypt: jest.fn().mockResolvedValue(null) });
      expect(await svc.getTurnstileSecret()).toBe('env-secret');
    });

    it('falls back to env (without throwing) when decryption fails', async () => {
      const decrypt = jest.fn().mockRejectedValue(new Error('kms down'));
      const { svc } = make({ row: 'ct', envSecret: 'env-secret', decrypt });
      expect(await svc.getTurnstileSecret()).toBe('env-secret');
    });

    it('returns null when nothing is configured or decryption fails with no env', async () => {
      expect(await make().svc.getTurnstileSecret()).toBeNull();
      const decrypt = jest.fn().mockRejectedValue(new Error('x'));
      expect(await make({ row: 'ct', decrypt }).svc.getTurnstileSecret()).toBeNull();
    });
  });

  describe('GCP-KMS wiring (SETTINGS_KMS_PROVIDER=gcp, SETTINGS_ENCRYPTION_KEY unset)', () => {
    it('decrypts the stored secret through the real EncryptionModule and uses it for siteverify', async () => {
      // Secret Manager fetch is stubbed (its dynamic import() can't run under Jest CJS);
      // the module factory must still pick GcpKeyProvider on its own.
      const delegate = jest
        .spyOn(GcpKeyProvider.prototype as any, 'getDelegate')
        .mockResolvedValue(new LocalKeyProvider(SEK));
      const ciphertext = await new LocalKeyProvider(SEK).encrypt('real-turnstile-secret');

      const prisma = { siteSettings: { findUnique: jest.fn().mockResolvedValue({ value: ciphertext }) } };
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            ignoreEnvFile: true,
            isGlobal: true,
            load: [() => ({ SETTINGS_KMS_PROVIDER: 'gcp', GCP_PROJECT_ID: 'p', SETTINGS_KMS_SECRET_ID: 'aecms-sek' })],
          }),
          EncryptionModule,
        ],
        providers: [CaptchaService, { provide: PrismaService, useValue: prisma }],
      }).compile();

      // Sanity: the app config really has no local key.
      expect(moduleRef.get(ConfigService).get('SETTINGS_ENCRYPTION_KEY')).toBeUndefined();
      expect(moduleRef.get(EncryptionService)).toBeDefined();

      const svc = moduleRef.get(CaptchaService);
      expect(await svc.isConfigured()).toBe(true);
      expect(delegate).toHaveBeenCalled();

      const fetchMock = respond(true) as unknown as jest.Mock;
      await expect(svc.verifyRequired('tok')).resolves.toBeUndefined();
      const body = new URLSearchParams(fetchMock.mock.calls[0][1].body);
      expect(body.get('secret')).toBe('real-turnstile-secret');
      expect(body.get('response')).toBe('tok');
    });
  });

  describe('verifyRequired', () => {
    it('reports whether a secret is configured', async () => {
      expect(await make({ envSecret: 's' }).svc.isConfigured()).toBe(true);
      expect(await make().svc.isConfigured()).toBe(false);
    });

    it('fails closed (503) only when unconfigured', async () => {
      await expect(make().svc.verifyRequired('tok')).rejects.toThrow(ServiceUnavailableException);
    });

    it('requires a token (400) when configured', async () => {
      await expect(make({ envSecret: 's' }).svc.verifyRequired(undefined)).rejects.toThrow(BadRequestException);
    });

    it('rejects an invalid token (400) and accepts a valid one', async () => {
      const { svc } = make({ row: 'ct', decrypt: jest.fn().mockResolvedValue('s') });
      respond(false);
      await expect(svc.verifyRequired('bad')).rejects.toThrow('failed');
      respond(true);
      await expect(svc.verifyRequired('good')).resolves.toBeUndefined();
    });
  });

  it('treats a network error as a failure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    global.fetch = jest.fn().mockRejectedValue(new Error('down')) as any;
    expect(await make().svc.verifyTurnstileToken('t', 's')).toBe(false);
  });
});
