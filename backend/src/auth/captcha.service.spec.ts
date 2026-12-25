import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { CaptchaService } from './captcha.service';

function make(secret: string | null) {
  const prisma: any = { siteSettings: { findUnique: jest.fn().mockResolvedValue(null) } };
  const config: any = { get: jest.fn((k: string, d?: string) => (k === 'TURNSTILE_SECRET_KEY' ? secret ?? undefined : d)) };
  return new CaptchaService(prisma, config);
}

describe('CaptchaService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });
  const respond = (success: boolean) => (global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success }) }) as any);

  it('reports whether a secret is configured', async () => {
    expect(await make('s').isConfigured()).toBe(true);
    expect(await make(null).isConfigured()).toBe(false);
  });

  it('fails closed when unconfigured', async () => {
    await expect(make(null).verifyRequired('tok')).rejects.toThrow(ServiceUnavailableException);
  });

  it('requires a token', async () => {
    await expect(make('s').verifyRequired(undefined)).rejects.toThrow(BadRequestException);
  });

  it('rejects an invalid token and accepts a valid one', async () => {
    respond(false);
    await expect(make('s').verifyRequired('bad')).rejects.toThrow('failed');
    respond(true);
    await expect(make('s').verifyRequired('good')).resolves.toBeUndefined();
  });

  it('treats a network error as a failure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    global.fetch = jest.fn().mockRejectedValue(new Error('down')) as any;
    expect(await make('s').verifyTurnstileToken('t', 's')).toBe(false);
  });
});
