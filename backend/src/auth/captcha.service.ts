import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { LocalKeyProvider } from '../settings/local-key.provider';

/** Cloudflare Turnstile verification, shared by registration and the public forms. */
@Injectable()
export class CaptchaService {
  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
  ) {}

  /** The secret from the ISM (DB first), falling back to the environment. */
  async getTurnstileSecret(): Promise<string | null> {
    const row = await this.prisma.siteSettings.findUnique({
      where: { key: 'security.turnstile_secret_key_enc' },
    });
    if (row?.value) {
      const sek = this.configService.get<string>('SETTINGS_ENCRYPTION_KEY', '');
      if (sek?.length === 64) {
        try {
          const kp = new LocalKeyProvider(sek);
          return await kp.decrypt(row.value);
        } catch { /* corrupted ciphertext — fall through */ }
      }
    }
    return this.configService.get<string>('TURNSTILE_SECRET_KEY') ?? null;
  }

  async verifyTurnstileToken(token: string, secretKey: string): Promise<boolean> {
    try {
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: secretKey, response: token }).toString(),
      });
      const data = (await res.json()) as { success: boolean };
      return data.success === true;
    } catch (e) {
      console.error('[captcha] Turnstile verification request failed:', e);
      return false;
    }
  }

  async isConfigured(): Promise<boolean> {
    return !!(await this.getTurnstileSecret());
  }

  /** Fail-closed: no secret configured means the caller is refused, not waved through. */
  async verifyRequired(token?: string): Promise<void> {
    const secret = await this.getTurnstileSecret();
    if (!secret) throw new ServiceUnavailableException('CAPTCHA is not configured');
    if (!token) throw new BadRequestException('CAPTCHA verification required');
    if (!(await this.verifyTurnstileToken(token, secret))) {
      throw new BadRequestException('CAPTCHA verification failed. Please try again.');
    }
  }
}
