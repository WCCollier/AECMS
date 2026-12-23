import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';

/** Order statuses that mean "money was not (or is no longer) taken" — they never grant access. */
export const UNPAID_ORDER_STATUSES = [
  'pending',
  'cancelled',
  'refunded',
] as const;

/**
 * FR-021 — the permanent member library.
 *
 * One `DigitalEntitlement` per (user, title). It is granted when an order containing the title
 * is paid, never expires and carries no download-count limit. Revocation only happens on refund
 * (or by staff). Guest orders (no user) are never granted — they are reported to staff.
 */
@Injectable()
export class EntitlementsService {
  private readonly logger = new Logger(EntitlementsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * Grant access for every digital product in a paid order. Idempotent (unique user+product).
   * A revoked entitlement is re-activated by a new paid purchase.
   */
  async grantForOrder(
    orderId: string,
  ): Promise<{ granted: number; skippedGuest: boolean }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: { product: { select: { id: true, product_type: true } } },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    const digitalProductIds = [
      ...new Set(
        order.items
          .filter((i) => i.product?.product_type === 'digital')
          .map((i) => i.product_id),
      ),
    ];
    if (digitalProductIds.length === 0)
      return { granted: 0, skippedGuest: false };

    if (!order.user_id) {
      // Digital is members-only (FR-021), so this should not happen; never guess an owner.
      this.logger.error(
        `Paid order ${order.order_number} has digital items but no user — not granted`,
      );
      await this.auditLog.log({
        event_type: 'digital.guest_order_unentitled',
        resource_type: 'order',
        resource_id: order.id,
        metadata: {
          order_number: order.order_number,
          email: order.email,
          product_ids: digitalProductIds,
        },
      });
      return { granted: 0, skippedGuest: true };
    }

    for (const productId of digitalProductIds) {
      await this.prisma.digitalEntitlement.upsert({
        where: {
          user_id_product_id: { user_id: order.user_id, product_id: productId },
        },
        create: {
          user_id: order.user_id,
          product_id: productId,
          order_id: order.id,
          source: 'purchase',
        },
        // A new paid purchase restores access that a previous refund revoked.
        update: { revoked_at: null, revoked_reason: null },
      });
    }

    this.logger.log(
      `Granted ${digitalProductIds.length} entitlement(s) for order ${order.order_number}`,
    );
    return { granted: digitalProductIds.length, skippedGuest: false };
  }

  /**
   * Revoke the entitlements an order granted (after a refund), unless the same title is still
   * covered by another paid, non-refunded order of that user.
   */
  async revokeForOrder(orderId: string, reason = 'refunded'): Promise<number> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: { include: { product: { select: { product_type: true } } } },
      },
    });
    if (!order || !order.user_id) return 0;

    const productIds = [
      ...new Set(
        order.items
          .filter((i) => i.product?.product_type === 'digital')
          .map((i) => i.product_id),
      ),
    ];
    let revoked = 0;
    for (const productId of productIds) {
      const stillCovered = await this.prisma.orderItem.count({
        where: {
          product_id: productId,
          order: {
            user_id: order.user_id,
            id: { not: order.id },
            paid_at: { not: null },
            status: { notIn: [...UNPAID_ORDER_STATUSES] },
          },
        },
      });
      if (stillCovered > 0) continue;
      const res = await this.prisma.digitalEntitlement.updateMany({
        where: {
          user_id: order.user_id,
          product_id: productId,
          revoked_at: null,
        },
        data: { revoked_at: new Date(), revoked_reason: reason },
      });
      revoked += res.count;
    }
    if (revoked > 0) {
      await this.auditLog.log({
        event_type: 'digital.entitlement_revoked',
        user_id: order.user_id,
        resource_type: 'order',
        resource_id: order.id,
        metadata: { reason, product_ids: productIds },
      });
    }
    return revoked;
  }

  /**
   * Self-heal: create any entitlement a user should have from paid orders but does not (a payment
   * that landed between a migration and a code deploy, or a failed grant). A *revoked* entitlement
   * is left alone — a refund must not be silently undone.
   */
  async ensureForUser(userId: string): Promise<number> {
    const items = await this.prisma.orderItem.findMany({
      where: {
        product: { product_type: 'digital' },
        order: {
          user_id: userId,
          paid_at: { not: null },
          status: { notIn: [...UNPAID_ORDER_STATUSES] },
        },
      },
      select: { product_id: true, order_id: true },
    });
    if (items.length === 0) return 0;

    const wanted = new Map<string, string>(); // product_id -> first order_id
    for (const i of items)
      if (!wanted.has(i.product_id)) wanted.set(i.product_id, i.order_id);

    const existing = await this.prisma.digitalEntitlement.findMany({
      where: { user_id: userId, product_id: { in: [...wanted.keys()] } },
      select: { product_id: true },
    });
    const have = new Set(existing.map((e) => e.product_id));
    const missing = [...wanted.entries()].filter(([pid]) => !have.has(pid));
    if (missing.length === 0) return 0;

    const res = await this.prisma.digitalEntitlement.createMany({
      data: missing.map(([product_id, order_id]) => ({
        user_id: userId,
        product_id,
        order_id,
        source: 'purchase',
      })),
      skipDuplicates: true,
    });
    return res.count;
  }

  /** The member's library: active entitlements with the files they can fetch. */
  async listLibrary(userId: string) {
    await this.ensureForUser(userId);
    const rows = await this.prisma.digitalEntitlement.findMany({
      where: {
        user_id: userId,
        revoked_at: null,
        product: { deleted_at: null },
      },
      orderBy: { granted_at: 'desc' },
      include: {
        product: {
          select: {
            id: true,
            title: true,
            slug: true,
            digital_files: {
              select: { id: true, format: true },
              orderBy: { format: 'asc' },
            },
          },
        },
      },
    });
    return rows.map((r) => ({
      entitlementId: r.id,
      productId: r.product_id,
      productName: r.product.title,
      productSlug: r.product.slug,
      grantedAt: r.granted_at,
      files: r.product.digital_files.map((f) => ({
        id: f.id,
        format: f.format as string,
      })),
    }));
  }

  /**
   * Resolve a file the member wants to receive and prove they are entitled to its title.
   * Throws 404 for an unknown file. `entitlement` is null when the member has no active
   * entitlement — the caller refuses (and logs) so the refusal is recorded against the title.
   */
  async authorizeFile(userId: string, fileId: string) {
    const file = await this.prisma.digitalProductFile.findUnique({
      where: { id: fileId },
      include: {
        product: {
          select: {
            id: true,
            title: true,
            digital_download_cap: true,
            deleted_at: true,
          },
        },
      },
    });
    if (!file || file.product.deleted_at)
      throw new NotFoundException('File not found');

    let entitlement = await this.findActive(userId, file.product_id);
    if (!entitlement) {
      await this.ensureForUser(userId);
      entitlement = await this.findActive(userId, file.product_id);
    }
    return { file, product: file.product, entitlement };
  }

  private findActive(userId: string, productId: string) {
    return this.prisma.digitalEntitlement.findFirst({
      where: { user_id: userId, product_id: productId, revoked_at: null },
    });
  }
}
