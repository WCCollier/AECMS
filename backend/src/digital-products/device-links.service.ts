import {
  BadRequestException,
  GoneException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { isDeviceLinkMethod } from './device-link-methods';
import { DeviceLinkVerificationService } from './device-link-verification.service';
import { DownloadLogService, RequestContext } from './download-log.service';
import { DigitalProductsService, MemberFile } from './digital-products.service';

/** A device link is valid for this long (minutes, not days). */
export const DEVICE_LINK_TTL_MS = 15 * 60 * 1000;
/** Old (expired/consumed/superseded) rows are purged opportunistically after this long. */
const PURGE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const GONE_MESSAGE =
  'This link has expired or was already used. Please create a new one from your library.';

export interface DeviceLinkMeta {
  productName: string;
  format: string;
  expiresAt: Date;
}

/**
 * FR-021 Option C — "Get it on your device".
 *
 * A signed-in owner mints a short-lived, single-use link (shown once, e.g. as a QR code) that
 * can be opened in an e-reader/phone browser that has no AECMS session.
 *
 *  - Only the SHA-256 of the token is stored; the raw token exists only in the minted URL.
 *  - `describe()` (the landing page's GET) is READ-ONLY, so link scanners/previews are harmless.
 *  - `redeem()` (POST) is the only step that releases the file. It re-checks entitlement, cap
 *    and the daily rate limit for the link's owner, logs on channel `device_link`, and consumes
 *    the link atomically (`UPDATE … WHERE consumed_at IS NULL AND expires_at > now`), so two
 *    concurrent redeems yield exactly one file.
 */
@Injectable()
export class DeviceLinksService {
  private readonly logger = new Logger(DeviceLinksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly digitalProducts: DigitalProductsService,
    private readonly downloadLog: DownloadLogService,
    private readonly config: ConfigService,
    private readonly verification: DeviceLinkVerificationService,
  ) {}

  static hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * Mint a link for the authenticated owner. Goes through the delivery gate first (entitlement,
   * cap, rate limit — refusals are logged), supersedes the owner's earlier unused links for the
   * same file, and returns the URL once.
   */
  async mint(
    userId: string,
    fileId: string,
    ctx: RequestContext = {},
    readerId?: string,
  ): Promise<{ url: string; expiresAt: Date }> {
    // Optional so existing clients keep working; when given it must be a known method.
    if (readerId !== undefined && !isDeviceLinkMethod(readerId)) {
      throw new BadRequestException('Unknown delivery method');
    }
    await this.digitalProducts.gateDelivery(userId, fileId, 'device_link', ctx);

    const token = crypto.randomBytes(24).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEVICE_LINK_TTL_MS);

    await this.prisma.digitalDeliveryLink.updateMany({
      where: {
        user_id: userId,
        digital_file_id: fileId,
        consumed_at: null,
        superseded_at: null,
      },
      data: { superseded_at: now },
    });
    await this.prisma.digitalDeliveryLink.create({
      data: {
        user_id: userId,
        digital_file_id: fileId,
        token_hash: DeviceLinksService.hashToken(token),
        expires_at: expiresAt,
        reader_id: readerId ?? null,
      },
    });
    void this.purgeOld(now);

    const base = this.config
      .get<string>('APP_URL', 'http://localhost:3000')
      .replace(/\/+$/, '');
    return { url: `${base}/get/${token}`, expiresAt };
  }

  /** Read-only metadata for the landing page. Never consumes, counts or logs a delivery. */
  async describe(token: string): Promise<DeviceLinkMeta> {
    const link = await this.findUsable(token);
    if (!link) throw new GoneException(GONE_MESSAGE);
    const file = await this.prisma.digitalProductFile.findUnique({
      where: { id: link.digital_file_id },
      include: { product: { select: { title: true } } },
    });
    if (!file) throw new GoneException(GONE_MESSAGE);
    return {
      productName: file.product.title,
      format: file.format as string,
      expiresAt: link.expires_at,
    };
  }

  /** Release the file exactly once. */
  async redeem(token: string, ctx: RequestContext = {}): Promise<MemberFile> {
    const link = await this.findUsable(token);
    if (!link) throw new GoneException(GONE_MESSAGE);

    // Entitlement + cap + daily rate limit for the link's owner (refusals are logged, the link
    // stays unused). Build the file BEFORE committing state so a failure costs nothing.
    const { file, entitlement, target } =
      await this.digitalProducts.gateDelivery(
        link.user_id,
        link.digital_file_id,
        'device_link',
        ctx,
      );
    let built: MemberFile;
    try {
      built = await this.digitalProducts.buildMemberFile(
        link.user_id,
        { ...file, product: { title: file.product.title } },
        entitlement,
      );
    } catch (err) {
      await this.downloadLog.record(target, false, 'delivery_failed', ctx);
      throw err;
    }

    // Atomic single-use: only one concurrent redeem can flip consumed_at.
    const consumed = await this.prisma.digitalDeliveryLink.updateMany({
      where: {
        id: link.id,
        consumed_at: null,
        superseded_at: null,
        expires_at: { gt: new Date() },
      },
      data: { consumed_at: new Date() },
    });
    if (consumed.count === 0) throw new GoneException(GONE_MESSAGE);

    await this.downloadLog.record(target, true, null, ctx);
    this.logger.log(
      `Device link redeemed: ${built.filename} (user ${link.user_id})`,
    );
    // Only a really consumed link can lead to a "did it arrive?" question. Fire-and-forget
    // (it never throws) so a slow mail server cannot delay the file.
    void this.verification.onLinkRedeemed(link);
    return built;
  }

  private async findUsable(token: string) {
    if (!token || token.length > 128) return null;
    const link = await this.prisma.digitalDeliveryLink.findUnique({
      where: { token_hash: DeviceLinksService.hashToken(token) },
    });
    if (!link) return null;
    if (link.consumed_at || link.superseded_at || link.expires_at <= new Date())
      return null;
    return link;
  }

  private async purgeOld(now: Date): Promise<void> {
    try {
      await this.prisma.digitalDeliveryLink.deleteMany({
        where: { expires_at: { lt: new Date(now.getTime() - PURGE_AFTER_MS) } },
      });
    } catch (err) {
      this.logger.warn(
        `Device link purge failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
