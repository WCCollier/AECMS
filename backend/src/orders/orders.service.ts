import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { pendingOrderTracker } from './pending-order-tracker';
import { PrismaService } from '../prisma/prisma.service';
import { CartService } from '../cart/cart.service';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { SettingsService } from '../settings/settings.service';
import { EncryptionService } from '../encryption/encryption.service';
import { CreateOrderDto, UpdateOrderStatusDto, UpdateFulfillmentDto, QueryOrdersDto } from './dto';
import { Prisma } from '@prisma/client';
import { AuditLogService } from '../audit/audit.service';
import { DIGITAL_ACCOUNT_REQUIRED_MESSAGE } from './digital-account-policy';
import { EntitlementsService } from '../digital-products/entitlements.service';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  /**
   * Hook registered by PaymentsService (which depends on this service, so it cannot be
   * injected here). Given an order's payment session it reports whether the buyer has
   * already paid; if not, it expires the session so it cannot be paid after cancellation.
   * Returns true when payment exists or is in progress (the order must NOT be cancelled).
   */
  private paymentSettler: ((order: { id: string; payment_method: string; payment_intent_id: string }) => Promise<boolean>) | null = null;

  setPaymentSettler(fn: NonNullable<OrdersService['paymentSettler']>) {
    this.paymentSettler = fn;
  }

  constructor(
    private prisma: PrismaService,
    private cartService: CartService,
    private auditLog: AuditLogService,
    private capabilitiesService: CapabilitiesService,
    private settingsService: SettingsService,
    private encryption: EncryptionService,
    private entitlements: EntitlementsService,
  ) {}

  private async computeShippingCents(
    hasPhysical: boolean,
    subtotalCents: number,
    destCountry?: string,
  ): Promise<number> {
    if (!hasPhysical) return 0;
    const enabled = (await this.settingsService.getEffective('shipping.enabled')) === 'true';
    if (!enabled) return 0;

    const freeThreshold = parseFloat(await this.settingsService.getEffective('shipping.free_threshold') ?? '0') || 0;
    if (freeThreshold > 0 && subtotalCents / 100 >= freeThreshold) return 0;

    const shopCountry = (await this.settingsService.getEffective('shop.address_country')) || 'US';
    const isInternational = destCountry && destCountry !== shopCountry;

    if (isInternational) {
      const rate = parseFloat(await this.settingsService.getEffective('shipping.international_rate') ?? '0') || 0;
      return Math.round(rate * 100);
    }

    const tier1Rate = parseFloat(await this.settingsService.getEffective('shipping.tier1_rate') ?? '0') || 0;
    return Math.round(tier1Rate * 100);
  }

  /**
   * Create order from cart
   */
  async createFromCart(
    dto: CreateOrderDto,
    userId?: string,
    sessionId?: string,
    userEmail?: string,
  ) {
    // Get cart
    const cart = await this.cartService.getCart(userId, sessionId);

    if (!cart.id || cart.items.length === 0) {
      throw new BadRequestException('Cart is empty');
    }

    // Determine product types in the cart
    const hasPhysical = cart.items.some((item: any) => item.product.product_type === 'physical');
    const hasDigital = cart.items.some((item: any) => item.product.product_type === 'digital');
    const hasService = cart.items.some((item: any) => item.product.product_type === 'service');

    // Enforce purchase capabilities
    if (!userId) {
      // Guest checkout — digital products are members-only (FR-021): downloads live in the
      // member library, so any cart containing a digital item needs an account.
      if (hasDigital) {
        throw new ForbiddenException(DIGITAL_ACCOUNT_REQUIRED_MESSAGE);
      }
      if (!await this.capabilitiesService.guestHasCapability('checkout.guest')) {
        throw new ForbiddenException('Guest checkout is not enabled on this site');
      }
      if (hasPhysical && !await this.capabilitiesService.guestHasCapability('purchase.physical')) {
        throw new ForbiddenException('An account is required to purchase physical products');
      }
      if (hasService && !await this.capabilitiesService.guestHasCapability('purchase.service')) {
        throw new ForbiddenException('An account is required to purchase service products');
      }
    } else {
      if (hasPhysical && !await this.capabilitiesService.userHasCapability(userId, 'purchase.physical')) {
        throw new ForbiddenException('You do not have permission to purchase physical products');
      }
      if (hasDigital && !await this.capabilitiesService.userHasCapability(userId, 'purchase.digital')) {
        throw new ForbiddenException('You do not have permission to purchase digital products');
      }
      if (hasService && !await this.capabilitiesService.userHasCapability(userId, 'purchase.service')) {
        throw new ForbiddenException('You do not have permission to purchase service products');
      }
    }

    if (hasPhysical && !dto.shipping_address) {
      throw new BadRequestException(
        'Shipping address required for physical products',
      );
    }

    // Validate stock availability
    for (const item of cart.items) {
      const product = await this.prisma.product.findUnique({
        where: { id: item.product_id },
      });

      if (!product || product.deleted_at) {
        throw new BadRequestException(`Product ${item.product.title} is no longer available`);
      }

      // When 'digital' is added to product_type, change to: product_type === 'physical'
      // See docs/Shape_Audit.md Item 5.
      if (
        product.product_type !== 'service' && (
          product.stock_status === 'out_of_stock' ||
          (product.stock_quantity != null && product.stock_quantity < item.quantity && product.stock_status !== 'backorder')
        )
      ) {
        throw new BadRequestException(`Insufficient stock for ${product.title}`);
      }
    }

    // Generate order number
    const orderNumber = this.generateOrderNumber();

    // Calculate totals
    const subtotal = cart.subtotal;
    const tax = 0;
    const shippingCents = await this.computeShippingCents(
      hasPhysical,
      Math.round(subtotal * 100),
      dto.shipping_address?.country,
    );
    const shipping = shippingCents / 100;
    const total = subtotal + tax + shipping;

    // Compose customer name from checkout form (first+last) or shipping address name
    const customerName = dto.customer_first_name
      ? `${dto.customer_first_name}${dto.customer_last_name ? ' ' + dto.customer_last_name : ''}`.trim()
      : dto.shipping_address?.name ?? undefined;

    // Create order
    const order = await this.prisma.order.create({
      data: {
        order_number: orderNumber,
        user_id: userId,
        email: userEmail ?? dto.guest_email ?? '',
        status: 'pending',
        subtotal,
        tax,
        shipping,
        total,
        payment_method: dto.payment_method ?? 'stripe',
        address_id: dto.address_id ?? null,
        customer_name_enc: await this.encryption.encrypt(customerName),
        shipping_name_enc: await this.encryption.encrypt(dto.shipping_address?.name ?? customerName),
        shipping_address_enc: await this.encryption.encrypt(dto.shipping_address?.street),
        shipping_city_enc: await this.encryption.encrypt(dto.shipping_address?.city),
        shipping_state: dto.shipping_address?.state,
        shipping_zip_enc: await this.encryption.encrypt(dto.shipping_address?.postal_code),
        shipping_country: dto.shipping_address?.country,
        items: {
          create: cart.items.map((item: any) => ({
            product_id: item.product_id,
            product_title: item.product.title ?? '',
            quantity: item.quantity,
            price: item.product.price,
          })),
        },
      },
      include: this.getOrderIncludes(),
    });
    // After the insert, not before: a sweep that counted just before the commit must see
    // the generation change (see pending-order-tracker.ts).
    pendingOrderTracker.markPossible();

    // Back-fill first/last name on user record if they didn't have one yet
    if (userId && dto.customer_first_name) {
      const userRecord = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { first_name_enc: true },
      });
      if (!userRecord?.first_name_enc) {
        await this.prisma.user.update({
          where: { id: userId },
          data: {
            first_name_enc: await this.encryption.encrypt(dto.customer_first_name),
            last_name_enc: await this.encryption.encrypt(dto.customer_last_name),
          },
        });
      }
    }

    // Update stock quantities
    for (const item of cart.items) {
      await this.prisma.product.update({
        where: { id: item.product_id },
        data: {
          stock_quantity: {
            decrement: item.quantity,
          },
        },
      });

      // Update stock status if needed
      const updated = await this.prisma.product.findUnique({
        where: { id: item.product_id },
      });
      // When 'digital' is added to product_type, change to: product_type === 'physical'. See docs/Shape_Audit.md Item 5.
      if (updated && updated.product_type !== 'service' && updated.stock_quantity != null && updated.stock_quantity <= 0) {
        await this.prisma.product.update({
          where: { id: item.product_id },
          data: { stock_status: 'out_of_stock' },
        });
      }
    }

    // Clear cart
    await this.cartService.clearCart(userId, sessionId);

    return await this.transformOrder(order);
  }

  /**
   * Find all orders (admin)
   */
  async findAll(query: QueryOrdersDto) {
    const {
      status,
      user_id,
      search,
      page = 1,
      limit = 20,
      sort_by = 'created_at',
      sort_order = 'desc',
    } = query;

    const skip = (page - 1) * limit;

    // Build where clause
    const where: Prisma.OrderWhereInput = {};

    if (status) {
      where.status = status;
    }

    if (user_id) {
      where.user_id = user_id;
    }

    if (search) {
      where.OR = [
        { order_number: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    // Execute queries
    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sort_by]: sort_order },
        include: this.getOrderIncludes(),
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      data: await Promise.all(orders.map((order) => this.transformOrder(order))),
      meta: {
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Find user's orders
   */
  async findUserOrders(userId: string, query: QueryOrdersDto) {
    return this.findAll({ ...query, user_id: userId });
  }

  /**
   * Find order by ID
   */
  async findById(id: string, userId?: string, isAdmin = false) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: this.getOrderIncludes(),
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Guests (no userId) can view orders that have no user_id (guest orders)
    if (!isAdmin && userId && order.user_id !== userId) {
      throw new ForbiddenException('Access denied');
    }
    if (!isAdmin && !userId && order.user_id !== null) {
      throw new ForbiddenException('Access denied');
    }

    return await this.transformOrder(order);
  }

  /**
   * Find order by order number
   */
  async findByOrderNumber(orderNumber: string, userId?: string, isAdmin = false) {
    const order = await this.prisma.order.findUnique({
      where: { order_number: orderNumber },
      include: this.getOrderIncludes(),
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Check access. Guests are deliberately denied: order numbers are guessable
    // (ORD-<timestamp>-<4 random chars>), so an unauthenticated lookup by number would expose
    // guest-order PII. Only the signed-in owner or an admin may read by number.
    if (!isAdmin && (!userId || order.user_id !== userId)) {
      throw new ForbiddenException('Access denied');
    }

    return await this.transformOrder(order);
  }

  /**
   * Update order status (admin)
   */
  async updateStatus(id: string, dto: UpdateOrderStatusDto, actorId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Validate status transition
    this.validateStatusTransition(order.status, dto.status);

    const updated = await this.prisma.order.update({
      where: { id },
      data: { status: dto.status },
      include: this.getOrderIncludes(),
    });

    await this.auditLog.log({
      event_type: 'order.status_changed',
      user_id: actorId ?? undefined,
      resource_type: 'order',
      resource_id: id,
      changes: { before: { status: order.status }, after: { status: dto.status } },
      metadata: undefined,
    });

    // A paid order that staff move to refunded/cancelled voids the sale, so the library copy
    // goes too (same rule as the refund endpoint: unless another paid order still covers the
    // title). Never let this block the status change.
    if (order.paid_at && (dto.status === 'refunded' || dto.status === 'cancelled')) {
      try {
        await this.entitlements.revokeForOrder(id, dto.status);
      } catch (err) {
        this.logger.error(`Failed to revoke library entitlements for order ${id} (${dto.status})`, err);
      }
    }

    return this.transformOrder(updated);
  }

  /**
   * Mark order as paid (called after payment confirmation)
   */
  /**
   * Status a freshly paid order should take. An order made up entirely of digital products
   * has nothing left to fulfil (downloads are available on payment), so it is complete;
   * anything with a physical or service item still needs fulfilment and stays processing.
   */
  paidStatusFor(items: Array<{ product?: { product_type?: string } | null }>): 'processing' | 'completed' {
    return items.length > 0 && items.every((i) => i.product?.product_type === 'digital')
      ? 'completed'
      : 'processing';
  }

  async markAsPaid(id: string, paymentIntentId: string, taxAmountCents?: number, taxDetails?: any) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { include: { product: { select: { product_type: true } } } } },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Only a pending order can become paid. A cancelled order has already had its stock
    // returned, so flipping it to processing would oversell: leave it alone and flag it
    // for a manual refund. Callers treat the throw as "do not send emails / tokens".
    if (order.status !== 'pending') {
      if (order.status === 'cancelled') {
        this.logger.error(`Payment ${paymentIntentId} received for CANCELLED order ${id} — manual refund required`);
        await this.auditLog.log({
          event_type: 'order.payment_on_cancelled',
          resource_type: 'order',
          resource_id: id,
          metadata: { payment_intent_id: paymentIntentId, action_required: 'refund' },
        });
      }
      throw new ConflictException(`Order is ${order.status}, not pending; payment not applied`);
    }

    const paidStatus = this.paidStatusFor(order.items);

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        status: paidStatus,
        payment_intent_id: paymentIntentId,
        paid_at: new Date(),
        ...(taxAmountCents != null ? { tax_amount: taxAmountCents } : {}),
        ...(taxDetails != null ? { tax_details: taxDetails } : {}),
      },
      include: this.getOrderIncludes(),
    });

    await this.auditLog.log({
      event_type: 'order.status_changed',
      resource_type: 'order',
      resource_id: id,
      changes: { before: { status: order.status }, after: { status: paidStatus } },
      metadata: { payment_intent_id: paymentIntentId },
    });

    return this.transformOrder(updated);
  }

  /**
   * Cancel order
   */
  async cancel(id: string, userId?: string, isAdmin = false) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Check access
    if (!isAdmin && order.user_id !== userId) {
      throw new ForbiddenException('Access denied');
    }

    // Only pending orders can be cancelled
    if (order.status !== 'pending') {
      throw new BadRequestException('Only pending orders can be cancelled');
    }

    // If a payment session exists, make sure the buyer has not paid, and close it so it
    // cannot be paid after the order is cancelled.
    if (order.payment_intent_id && order.payment_method && this.paymentSettler) {
      const paid = await this.paymentSettler({
        id: order.id,
        payment_method: order.payment_method,
        payment_intent_id: order.payment_intent_id,
      });
      if (paid) {
        throw new BadRequestException('Payment for this order is in progress or complete and it cannot be cancelled');
      }
    }

    await this.cancelPendingOrder(id, userId ? 'cancelled_by_user' : 'cancelled', userId);

    const updated = await this.prisma.order.findUnique({
      where: { id },
      include: this.getOrderIncludes(),
    });
    return this.transformOrder(updated);
  }

  /**
   * Cancel a pending order and return its stock to inventory.
   *
   * Idempotent and race-safe: only the caller that flips pending -> cancelled restores
   * stock, so webhook + sweep + manual cancel can all fire without double-restoring.
   * Returns true if this call performed the cancellation.
   */
  async cancelPendingOrder(id: string, reason: string, actorUserId?: string): Promise<boolean> {
    const restored = await this.prisma.$transaction(async (tx) => {
      const flipped = await tx.order.updateMany({
        where: { id, status: 'pending' },
        data: { status: 'cancelled' },
      });
      if (flipped.count === 0) return false;

      const items = await tx.orderItem.findMany({ where: { order_id: id } });
      for (const item of items) {
        await tx.product.update({
          where: { id: item.product_id },
          data: { stock_quantity: { increment: item.quantity } },
        });
        // Re-open the product only if it was out of stock and now has units again.
        // (Never force in_stock on backorder/other statuses.)
        await tx.product.updateMany({
          where: { id: item.product_id, stock_status: 'out_of_stock', stock_quantity: { gt: 0 } },
          data: { stock_status: 'in_stock' },
        });
      }
      return true;
    });

    if (restored) {
      await this.auditLog.log({
        event_type: 'order.status_changed',
        user_id: actorUserId,
        resource_type: 'order',
        resource_id: id,
        changes: { before: { status: 'pending' }, after: { status: 'cancelled' } },
        metadata: { reason, stock_restored: true },
      });
    }
    return restored;
  }

  /**
   * Update fulfillment info for a physical order (tracking number, carrier, mark shipped)
   */
  async updateFulfillment(id: string, dto: UpdateFulfillmentDto, actorId?: string) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found');

    const data: any = {};
    if (dto.tracking_number !== undefined) data.tracking_number = dto.tracking_number;
    if (dto.tracking_carrier !== undefined) data.tracking_carrier = dto.tracking_carrier;
    if (dto.mark_shipped && order.status === 'processing') {
      this.validateStatusTransition(order.status, 'shipped');
      data.status = 'shipped';
      data.shipped_at = new Date();
    }
    if (dto.scheduled_note !== undefined) data.scheduled_note = dto.scheduled_note;
    if (dto.mark_scheduled && order.status === 'processing') {
      this.validateStatusTransition(order.status, 'scheduled');
      data.status = 'scheduled';
      data.scheduled_at = dto.scheduled_at ? new Date(dto.scheduled_at) : new Date();
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data,
      include: this.getOrderIncludes(),
    });

    if (data.status) {
      await this.auditLog.log({
        event_type: 'order.status_changed',
        user_id: actorId ?? undefined,
        resource_type: 'order',
        resource_id: id,
        changes: { before: { status: order.status }, after: { status: data.status } },
        metadata: undefined,
      });
    }

    return this.transformOrder(updated);
  }


  /**
   * Generate unique order number
   */
  private generateOrderNumber(): string {
    const timestamp = Date.now().toString(36).toUpperCase();
    const random = Math.random().toString(36).substring(2, 6).toUpperCase();
    return `ORD-${timestamp}-${random}`;
  }

  /**
   * Validate status transition
   */
  private validateStatusTransition(currentStatus: string, newStatus: string) {
    const validTransitions: Record<string, string[]> = {
      pending: ['processing', 'cancelled'],
      processing: ['shipped', 'scheduled', 'completed', 'cancelled', 'refunded'],
      shipped: ['completed', 'refunded'],
      scheduled: ['completed', 'cancelled', 'refunded'],
      completed: ['refunded'],
      cancelled: [],
      refunded: [],
    };

    if (!validTransitions[currentStatus]?.includes(newStatus)) {
      throw new BadRequestException(
        `Cannot transition from ${currentStatus} to ${newStatus}`,
      );
    }
  }

  /**
   * Get order includes
   */
  private getOrderIncludes() {
    return {
      items: {
        include: {
          product: {
            select: {
              id: true,
              title: true,
              slug: true,
              product_type: true,
            },
          },
        },
      },
      user: {
        select: {
          id: true,
          email: true,
          first_name_enc: true,
          last_name_enc: true,
        },
      },
    };
  }

  /**
   * Transform order response
   */
  private async transformOrder(order: any) {
    const customerName = await this.encryption.decrypt(order.customer_name_enc);
    const shippingName = await this.encryption.decrypt(order.shipping_name_enc);
    const shippingStreet = await this.encryption.decrypt(order.shipping_address_enc);
    const shippingCity = await this.encryption.decrypt(order.shipping_city_enc);
    const shippingZip = await this.encryption.decrypt(order.shipping_zip_enc);

    return {
      ...order,
      customer_name: customerName ?? null,
      subtotal: parseFloat(order.subtotal.toString()),
      tax: parseFloat(order.tax.toString()),
      shipping: parseFloat(order.shipping.toString()),
      total: parseFloat(order.total.toString()),
      // Remap encrypted shipping columns → nested object the frontend expects
      shipping_address: shippingStreet ? {
        street: shippingStreet,
        city: shippingCity ?? '',
        state: order.shipping_state ?? '',
        postal_code: shippingZip ?? '',
        country: order.shipping_country ?? '',
      } : null,
      items: order.items.map((item: any) => {
        const unitPrice = parseFloat(item.price.toString());
        return {
          ...item,
          product_name: item.product?.title ?? '',
          product_sku: item.product?.sku ?? '',
          unit_price: unitPrice,
          total_price: unitPrice * item.quantity,
        };
      }),
    };
  }

  async taxReport(from: Date, to: Date) {
    const toEnd = new Date(to);
    toEnd.setHours(23, 59, 59, 999);

    const orders = await this.prisma.order.findMany({
      where: {
        created_at: { gte: from, lte: toEnd },
        status: { not: 'pending' },
        tax_amount: { not: null, gt: 0 },
      },
      select: {
        id: true,
        order_number: true,
        created_at: true,
        total: true,
        tax_amount: true,
        shipping_state: true,
        payment_method: true,
      },
      orderBy: { created_at: 'asc' },
    });

    const totalCents = orders.reduce((sum, o) => sum + (o.tax_amount ?? 0), 0);

    // Group by state
    const byState: Record<string, number> = {};
    for (const o of orders) {
      const state = o.shipping_state || 'N/A';
      byState[state] = (byState[state] ?? 0) + (o.tax_amount ?? 0);
    }

    return {
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      total_tax_cents: totalCents,
      total_tax_dollars: (totalCents / 100).toFixed(2),
      order_count: orders.length,
      by_state: Object.entries(byState).map(([state, cents]) => ({
        state,
        tax_cents: cents,
        tax_dollars: (cents / 100).toFixed(2),
      })),
      orders: orders.map((o) => ({
        order_number: o.order_number,
        date: o.created_at.toISOString().slice(0, 10),
        total: parseFloat(o.total.toString()),
        tax_cents: o.tax_amount,
        tax_dollars: ((o.tax_amount ?? 0) / 100).toFixed(2),
        state: o.shipping_state,
        payment_method: o.payment_method,
      })),
    };
  }

  async exportCsv(from: Date, to: Date): Promise<string> {
    // Include day boundary on 'to' date
    const toEnd = new Date(to);
    toEnd.setHours(23, 59, 59, 999);

    const orders = await this.prisma.order.findMany({
      where: {
        created_at: { gte: from, lte: toEnd },
        status: { not: 'pending' },
      },
      include: {
        items: {
          include: { product: { select: { title: true } } },
        },
      },
      orderBy: { created_at: 'asc' },
    });

    const rows: string[] = [
      [
        'date', 'type', 'order_number', 'customer_email', 'customer_name',
        'payment_method', 'payment_reference', 'items',
        'subtotal', 'tax', 'shipping', 'total', 'status', 'notes',
      ].join(','),
    ];

    const csvVal = (v: string | number | null | undefined) => {
      const s = String(v ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };

    const formatMoney = (d: any) =>
      d != null ? parseFloat(d.toString()).toFixed(2) : '0.00';

    for (const order of orders) {
      const customerName = await this.encryption.decrypt(order.customer_name_enc);
      const itemsStr = order.items
        .map((i: any) => {
          const title = (i.product_title && i.product_title.length > 0)
            ? i.product_title
            : (i.product?.title ?? i.product_id);
          return `${title} × ${i.quantity}`;
        })
        .join('; ');

      // Sale row
      rows.push([
        csvVal(order.paid_at ? order.paid_at.toISOString() : order.created_at.toISOString()),
        csvVal('sale'),
        csvVal(order.order_number),
        csvVal(order.email),
        csvVal(customerName ?? ''),
        csvVal(order.payment_method),
        csvVal(order.payment_intent_id ?? ''),
        csvVal(itemsStr),
        csvVal(formatMoney(order.subtotal)),
        csvVal(formatMoney(order.tax)),
        csvVal(formatMoney(order.shipping)),
        csvVal(formatMoney(order.total)),
        csvVal(order.status),
        csvVal(''),
      ].join(','));

      // Refund row (if applicable)
      if (order.status === 'refunded') {
        const refundDate = order.refunded_at ?? order.updated_at;
        const refundTotal = order.refund_amount != null
          ? `-${parseFloat(order.refund_amount.toString()).toFixed(2)}`
          : `-${formatMoney(order.total)}`;
        const notes = order.refunded_at ? '' : 'refunded_at unavailable — using updated_at';

        rows.push([
          csvVal(refundDate.toISOString()),
          csvVal('refund'),
          csvVal(order.order_number),
          csvVal(order.email),
          csvVal(customerName ?? ''),
          csvVal(order.payment_method),
          csvVal(order.refund_id ?? order.payment_intent_id ?? ''),
          csvVal(itemsStr),
          csvVal(`-${formatMoney(order.subtotal)}`),
          csvVal(`-${formatMoney(order.tax)}`),
          csvVal(`-${formatMoney(order.shipping)}`),
          csvVal(refundTotal),
          csvVal('refunded'),
          csvVal(notes),
        ].join(','));
      }
    }

    return rows.join('\n');
  }
}
