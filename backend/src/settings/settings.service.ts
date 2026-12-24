import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import type { KeyProvider } from './key-provider.interface';
import { KEY_PROVIDER } from './key-provider.interface';

const REDACTED = '••••••••';

const isEncryptedKey = (key: string): boolean => key.endsWith('_enc');

/**
 * How long a plain (non-secret) setting read stays in memory. Public pages read several
 * settings per render; without this every anonymous hit is a database query, which keeps
 * the (scale-to-zero) database awake. A write through set() clears the cache on that
 * instance at once; other instances catch up within this TTL.
 */
export const SETTINGS_CACHE_TTL_MS = 60_000;

// Maps setting keys to corresponding env var names (fallback when DB is empty)
const ENV_KEY_MAP: Record<string, string> = {
  'general.site_title':                  'SITE_TITLE',
  'general.tagline':                     'SITE_TAGLINE',
  'general.timezone':                    'SITE_TIMEZONE',
  'general.date_format':                 'SITE_DATE_FORMAT',
  'general.homepage_mode':               'HOMEPAGE_MODE',
  'general.homepage_page_id':            'HOMEPAGE_PAGE_ID',
  'identity.logo_url':                   'IDENTITY_LOGO_URL',
  'identity.favicon_url':                'IDENTITY_FAVICON_URL',
  'identity.brand_color':                'IDENTITY_BRAND_COLOR',
  'email.smtp_host':                     'SMTP_HOST',
  'email.smtp_port':                     'SMTP_PORT',
  'email.smtp_security':                 'SMTP_SECURITY',
  'email.smtp_user':                     'SMTP_USER',
  'email.smtp_pass_enc':                 'SMTP_PASS',
  'email.system_from':                   'SMTP_FROM',
  'email.from_name':                     'EMAIL_FROM_NAME',
  'email.kindle_from':                   'KINDLE_FROM_ADDRESS',
  // email.notification_from — no env fallback; falls back to email.system_from in code
  'payment.stripe_publishable_key':      'STRIPE_PUBLISHABLE_KEY',
  'payment.stripe_secret_key_enc':       'STRIPE_SECRET_KEY',
  'payment.stripe_webhook_secret_enc':   'STRIPE_WEBHOOK_SECRET',
  'payment.paypal_mode':                 'PAYPAL_MODE',
  'payment.paypal_client_id':            'PAYPAL_CLIENT_ID',
  'payment.paypal_client_secret_enc':    'PAYPAL_CLIENT_SECRET',
  // ESM — External Storage Manager
  'storage.provider_type':              'STORAGE_PROVIDER_TYPE',
  'storage.local_path':                 'STORAGE_PATH',
  'storage.gcs_project_id':            'GCS_PROJECT_ID',
  'storage.gcs_bucket_media':          'GCS_BUCKET_MEDIA',
  'storage.gcs_bucket_digital':        'GCS_BUCKET_DIGITAL',
  'storage.gcs_endpoint':              'GCS_ENDPOINT',
  'storage.gcs_credentials_json_enc':  'GCS_CREDENTIALS_JSON',
  'storage.s3_region':                 'S3_REGION',
  'storage.s3_endpoint':               'S3_ENDPOINT',
  'storage.s3_bucket_media':           'S3_BUCKET_MEDIA',
  'storage.s3_bucket_digital':         'S3_BUCKET_DIGITAL',
  'storage.s3_access_key_id':          'S3_ACCESS_KEY_ID',
  'storage.s3_secret_access_key_enc':  'S3_SECRET_ACCESS_KEY',
  'storage.cdn_base_url':              'STORAGE_CDN_BASE_URL',
  // Digital library (FR-021): successful deliveries per member per title per rolling 24 h (default 10)
  'digital.daily_download_limit':      'DIGITAL_DAILY_DOWNLOAD_LIMIT',
  // SEO
  'seo.site_name':                     'SITE_NAME',
  'seo.canonical_domain':              'APP_URL',
  // Security — Cloudflare Turnstile CAPTCHA (env vars kept for transition period)
  'security.turnstile_site_key':       'TURNSTILE_SITE_KEY',
  'security.turnstile_secret_key_enc': 'TURNSTILE_SECRET_KEY',
  // Appearance (no env fallback — custom palettes are DB-only)
  // mul.* keys (no env fallback — always configured via admin UI)
};

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);
  /** Bumped on every invalidation; a read that started before a bump must not fill the cache. */
  private cacheVersion = 0;
  private readonly cache = new Map<string, { value: string | null; expires: number }>();

  constructor(
    private prisma: PrismaService,
    private auditLogService: AuditLogService,
    @Inject(KEY_PROVIDER) private keyProvider: KeyProvider,
  ) {}

  /** Returns all settings as key→value, with _enc values redacted to '••••••••'.
   *  Keys not in DB are filled from ENV_KEY_MAP fallbacks so the UI always shows active config. */
  async getAll(): Promise<Record<string, string>> {
    const rows = await this.prisma.siteSettings.findMany();
    const dbKeySet = new Set(rows.map((r) => r.key));
    const result: Record<string, string> = {};
    for (const row of rows) {
      result[row.key] = isEncryptedKey(row.key) ? REDACTED : row.value;
    }
    for (const [settingKey, envKey] of Object.entries(ENV_KEY_MAP)) {
      if (!dbKeySet.has(settingKey)) {
        const envValue = process.env[envKey];
        if (envValue) {
          result[settingKey] = isEncryptedKey(settingKey) ? REDACTED : envValue;
        }
      }
    }
    return result;
  }

  /** Returns setting keys whose active value comes from an env var, not the DB. */
  async getEnvSourcedKeys(): Promise<string[]> {
    const rows = await this.prisma.siteSettings.findMany({ select: { key: true } });
    const dbKeySet = new Set(rows.map((r) => r.key));
    return Object.entries(ENV_KEY_MAP)
      .filter(([settingKey, envKey]) => !dbKeySet.has(settingKey) && Boolean(process.env[envKey]))
      .map(([settingKey]) => settingKey);
  }

  /** The registration policy, plus the roles it can name. */
  async getRegistrationPolicy() {
    const [defaultRole, requireApproval, roles] = await Promise.all([
      this.get('general.default_role'),
      this.get('general.require_registration_approval'),
      this.prisma.role.findMany({ where: { name: { not: 'guest' } }, select: { name: true, label: true }, orderBy: { name: 'asc' } }),
    ]);
    return {
      default_role: defaultRole || 'member',
      require_registration_approval: requireApproval === 'true',
      roles,
    };
  }

  async setRegistrationPolicy(input: { default_role?: string; require_registration_approval?: boolean }, userId: string) {
    const updates: Record<string, string> = {};
    if (input.default_role !== undefined) {
      const role = await this.prisma.role.findUnique({ where: { name: input.default_role } });
      if (!role || role.name === 'guest') throw new BadRequestException('Unknown role');
      updates['general.default_role'] = role.name;
    }
    if (input.require_registration_approval !== undefined) {
      updates['general.require_registration_approval'] = input.require_registration_approval ? 'true' : 'false';
    }
    await this.set(updates, userId);
  }

  /** Returns the decrypted plaintext value for a single key, or null if not set */
  async get(key: string): Promise<string | null> {
    // Secrets (_enc keys) are never cached: plaintext stays out of long-lived memory.
    const cacheable = !isEncryptedKey(key);
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit && hit.expires > Date.now()) return hit.value;
    }
    const version = this.cacheVersion;
    const row = await this.prisma.siteSettings.findUnique({ where: { key } });
    const fill = (value: string | null) => {
      // A set() that landed while this read was in flight may have made `value` stale.
      if (version === this.cacheVersion) this.cache.set(key, { value, expires: Date.now() + SETTINGS_CACHE_TTL_MS });
    };
    if (!row || !row.value) {
      if (cacheable) fill(null);
      return null;
    }
    if (cacheable) {
      fill(row.value);
      return row.value;
    }
    if (isEncryptedKey(key)) {
      try {
        return await this.keyProvider.decrypt(row.value);
      } catch {
        this.logger.warn(`Failed to decrypt setting: ${key}`);
        return null;
      }
    }
    return row.value;
  }

  /**
   * Returns the effective value: DB (decrypted) takes precedence over env fallback.
   * For encrypted keys, falls back to the raw env var value (stored plaintext in env).
   */
  async getEffective(key: string): Promise<string> {
    const dbValue = await this.get(key);
    if (dbValue !== null && dbValue !== '') return dbValue;
    const envKey = ENV_KEY_MAP[key];
    return (envKey ? process.env[envKey] : undefined) ?? '';
  }

  /**
   * Upserts one or more settings keys.
   * - Encrypted keys: encrypts before write; '••••••••' or '' preserves existing.
   * - All changes logged to AuditLog.
   */
  async set(updates: Record<string, string>, userId: string): Promise<void> {
    try {
      await this.writeSettings(updates, userId);
    } finally {
      // Even a partial failure may have written some keys; never serve stale values after it.
      this.cacheVersion++;
      this.cache.clear();
    }
  }

  private async writeSettings(updates: Record<string, string>, userId: string): Promise<void> {
    for (const [key, value] of Object.entries(updates)) {
      const isEnc = isEncryptedKey(key);

      // Skip placeholder / empty values for encrypted fields
      if (isEnc && (!value || value === REDACTED)) {
        continue;
      }

      const existing = await this.prisma.siteSettings.findUnique({ where: { key } });
      const oldDisplayValue = existing
        ? (isEnc ? REDACTED : existing.value)
        : null;

      let storedValue = value;
      if (isEnc) {
        storedValue = await this.keyProvider.encrypt(value);
      }

      await this.prisma.siteSettings.upsert({
        where: { key },
        create: { key, value: storedValue, updated_by: userId },
        update: { value: storedValue, updated_by: userId },
      });

      await this.auditLogService.log({
        event_type: 'settings.changed',
        user_id: userId,
        resource_type: 'settings',
        resource_id: key,
        changes: {
          before: { [key]: oldDisplayValue ?? '' },
          after: { [key]: isEnc ? REDACTED : value },
        },
      });

      // Toggle-on backfill: when approval requirement is first enabled, auto-approve
      // all currently email-verified users so they are not retroactively locked out.
      if (key === 'general.require_registration_approval' && value === 'true') {
        const oldValue = existing?.value;
        if (oldValue !== 'true') {
          const result = await this.prisma.user.updateMany({
            where: {
              email_verified: true,
              approved_at: null,
              deleted_at: null,
            },
            data: { approved_at: new Date(), approved_by: userId },
          });
          this.logger.log(`[registration-approval] backfilled ${result.count} existing verified users`);
        }
      }
    }
  }
}
