import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AuditLogService } from '../audit/audit.service';

export type DeliveryChannel = 'download' | 'kindle' | 'device_link';

export interface RequestContext {
  ip?: string;
  userAgent?: string;
}

/** Default successful deliveries per member per title per rolling 24 h (setting digital.daily_download_limit). */
export const DEFAULT_DAILY_DOWNLOAD_LIMIT = 10;

/** Anomaly thresholds (staff report). Constants on purpose — adjust in code if they prove noisy. */
export const ANOMALY_THRESHOLDS = {
  /** rate-limit refusals for one member+title within 7 days */
  rateLimitRefusals7d: 3,
  /** successful deliveries across all titles within 24 h */
  deliveries24h: 25,
  /** distinct client IPs (hashed) on one title within 24 h */
  distinctIps24h: 3,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DeliveryTarget {
  userId: string;
  productId: string;
  productCap: number | null;
  fileId?: string | null;
  format?: string | null;
  channel: DeliveryChannel;
}

export interface AnomalyRow {
  kind: 'rate_limit_refusals' | 'high_volume' | 'many_ips';
  userId: string;
  email: string | null;
  productId: string | null;
  productName: string | null;
  count: number;
  windowHours: number;
  lastAt: Date | null;
}

/**
 * FR-021 safety net for the permanent library: a log row for every delivery attempt on any
 * channel, a per-member-per-title daily rate limit, an optional per-title lifetime cap, and a
 * staff-facing anomaly report.
 */
@Injectable()
export class DownloadLogService {
  private readonly logger = new Logger(DownloadLogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly auditLog: AuditLogService,
  ) {}

  /** SHA-256 of the client IP — the raw address is never stored (FR-010 convention). */
  hashIp(ip?: string | null): string | null {
    if (!ip) return null;
    return crypto.createHash('sha256').update(ip).digest('hex');
  }

  /** Configured daily limit; falls back to the default for unset / invalid values. */
  async getDailyLimit(): Promise<number> {
    try {
      const raw = await this.settings.getEffective(
        'digital.daily_download_limit',
      );
      const n = parseInt(raw ?? '', 10);
      return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_DOWNLOAD_LIMIT;
    } catch {
      return DEFAULT_DAILY_DOWNLOAD_LIMIT;
    }
  }

  /** Write one log row. Never throws — logging must not break a delivery that already succeeded. */
  async record(
    target: Pick<
      DeliveryTarget,
      'userId' | 'productId' | 'fileId' | 'format' | 'channel'
    >,
    success: boolean,
    failureReason: string | null,
    ctx: RequestContext = {},
  ): Promise<void> {
    try {
      await this.prisma.digitalDownloadLog.create({
        data: {
          user_id: target.userId,
          product_id: target.productId,
          digital_file_id: target.fileId ?? null,
          format: target.format ?? null,
          channel: target.channel,
          success,
          failure_reason: failureReason,
          ip_hash: this.hashIp(ctx.ip),
          user_agent: ctx.userAgent ? ctx.userAgent.slice(0, 255) : null,
        },
      });
    } catch (err: unknown) {
      this.logger.error(
        `Failed to write download log row: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Gate a delivery: lifetime per-title cap (if configured), then the daily rate limit.
   * Refusals are logged. Throws 403 `cap_reached` / 429 `rate_limited`; returns normally to proceed.
   */
  async enforce(
    target: DeliveryTarget,
    ctx: RequestContext = {},
  ): Promise<void> {
    if (target.productCap != null) {
      const delivered = await this.prisma.digitalDownloadLog.count({
        where: {
          user_id: target.userId,
          product_id: target.productId,
          success: true,
        },
      });
      if (delivered >= target.productCap) {
        await this.record(target, false, 'cap_reached', ctx);
        throw new HttpException(
          'The download limit for this title has been reached. Please contact us if you need more.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const limit = await this.getDailyLimit();
    const since = new Date(Date.now() - DAY_MS);
    const today = await this.prisma.digitalDownloadLog.count({
      where: {
        user_id: target.userId,
        product_id: target.productId,
        success: true,
        created_at: { gte: since },
      },
    });
    if (today >= limit) {
      // First refusal in the window raises a staff-visible audit event; later ones only add log rows.
      const priorRefusals = await this.prisma.digitalDownloadLog.count({
        where: {
          user_id: target.userId,
          product_id: target.productId,
          failure_reason: 'rate_limited',
          created_at: { gte: since },
        },
      });
      await this.record(target, false, 'rate_limited', ctx);
      if (priorRefusals === 0) {
        await this.auditLog.log({
          event_type: 'digital.rate_limited',
          user_id: target.userId,
          resource_type: 'product',
          resource_id: target.productId,
          metadata: { channel: target.channel, limit, delivered_24h: today },
        });
      }
      throw new HttpException(
        `You have reached today's download limit for this title (${limit}). Please try again tomorrow.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Staff-visible anomaly report (see ANOMALY_THRESHOLDS). */
  async anomalies(): Promise<AnomalyRow[]> {
    const now = Date.now();
    const since24h = new Date(now - DAY_MS);
    const since7d = new Date(now - 7 * DAY_MS);
    const rows: AnomalyRow[] = [];

    // 1. repeated rate-limit refusals on one title
    const refusals = await this.prisma.digitalDownloadLog.groupBy({
      by: ['user_id', 'product_id'],
      where: { failure_reason: 'rate_limited', created_at: { gte: since7d } },
      _count: { _all: true },
      _max: { created_at: true },
    });
    for (const g of refusals) {
      if (g._count._all >= ANOMALY_THRESHOLDS.rateLimitRefusals7d) {
        rows.push({
          kind: 'rate_limit_refusals',
          userId: g.user_id,
          email: null,
          productId: g.product_id,
          productName: null,
          count: g._count._all,
          windowHours: 168,
          lastAt: g._max.created_at,
        });
      }
    }

    // 2. abnormal total volume across titles
    const volume = await this.prisma.digitalDownloadLog.groupBy({
      by: ['user_id'],
      where: { success: true, created_at: { gte: since24h } },
      _count: { _all: true },
      _max: { created_at: true },
    });
    for (const g of volume) {
      if (g._count._all >= ANOMALY_THRESHOLDS.deliveries24h) {
        rows.push({
          kind: 'high_volume',
          userId: g.user_id,
          email: null,
          productId: null,
          productName: null,
          count: g._count._all,
          windowHours: 24,
          lastAt: g._max.created_at,
        });
      }
    }

    // 3. one title fetched from many distinct IPs (shared/leaked account)
    const recent = await this.prisma.digitalDownloadLog.findMany({
      where: {
        success: true,
        created_at: { gte: since24h },
        ip_hash: { not: null },
      },
      select: {
        user_id: true,
        product_id: true,
        ip_hash: true,
        created_at: true,
      },
      take: 5000,
    });
    const byKey = new Map<
      string,
      { ips: Set<string>; last: Date; user: string; product: string }
    >();
    for (const r of recent) {
      const k = `${r.user_id}:${r.product_id}`;
      const cur = byKey.get(k) ?? {
        ips: new Set<string>(),
        last: r.created_at,
        user: r.user_id,
        product: r.product_id,
      };
      cur.ips.add(r.ip_hash as string);
      if (r.created_at > cur.last) cur.last = r.created_at;
      byKey.set(k, cur);
    }
    for (const v of byKey.values()) {
      if (v.ips.size >= ANOMALY_THRESHOLDS.distinctIps24h) {
        rows.push({
          kind: 'many_ips',
          userId: v.user,
          email: null,
          productId: v.product,
          productName: null,
          count: v.ips.size,
          windowHours: 24,
          lastAt: v.last,
        });
      }
    }

    if (rows.length === 0) return rows;

    const userIds = [...new Set(rows.map((r) => r.userId))];
    const productIds = [
      ...new Set(rows.map((r) => r.productId).filter((p): p is string => !!p)),
    ];
    const [users, products] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, email: true },
      }),
      this.prisma.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, title: true },
      }),
    ]);
    const emailById = new Map(users.map((u) => [u.id, u.email]));
    const titleById = new Map(products.map((p) => [p.id, p.title]));
    for (const r of rows) {
      r.email = emailById.get(r.userId) ?? null;
      r.productName = r.productId ? (titleById.get(r.productId) ?? null) : null;
    }
    return rows.sort(
      (a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0),
    );
  }
}
