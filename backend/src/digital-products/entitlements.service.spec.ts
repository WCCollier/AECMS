/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- mock-heavy spec: Prisma is a hand-built `any` mock */
import { NotFoundException } from '@nestjs/common';
import { EntitlementsService } from './entitlements.service';

describe('EntitlementsService', () => {
  const prisma: any = {
    order: { findUnique: jest.fn() },
    orderItem: { findMany: jest.fn(), count: jest.fn() },
    digitalEntitlement: {
      upsert: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      createMany: jest.fn(),
      updateMany: jest.fn(),
    },
    digitalProductFile: { findUnique: jest.fn() },
  };
  const audit: any = { log: jest.fn() };
  let svc: EntitlementsService;

  const digitalItem = (product_id = 'p1') => ({
    product_id,
    product: { id: product_id, product_type: 'digital' },
  });

  beforeEach(() => {
    jest.resetAllMocks();
    svc = new EntitlementsService(prisma, audit);
  });

  describe('grantForOrder', () => {
    it('grants one entitlement per digital title (deduped) for a member order', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o1',
        order_number: 'ORD-1',
        user_id: 'u1',
        items: [
          digitalItem('p1'),
          digitalItem('p1'),
          digitalItem('p2'),
          { product_id: 'x', product: { id: 'x', product_type: 'physical' } },
        ],
      });

      const res = await svc.grantForOrder('o1');

      expect(res).toEqual({ granted: 2, skippedGuest: false });
      expect(prisma.digitalEntitlement.upsert).toHaveBeenCalledTimes(2);
      expect(prisma.digitalEntitlement.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_id_product_id: { user_id: 'u1', product_id: 'p1' } },
          create: expect.objectContaining({
            user_id: 'u1',
            product_id: 'p1',
            order_id: 'o1',
            source: 'purchase',
          }),
          update: { revoked_at: null, revoked_reason: null },
        }),
      );
    });

    it('creates no expiry or count fields (permanent, unlimited)', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o1',
        order_number: 'O',
        user_id: 'u1',
        items: [digitalItem()],
      });
      await svc.grantForOrder('o1');
      const create = prisma.digitalEntitlement.upsert.mock.calls[0][0].create;
      expect(Object.keys(create).sort()).toEqual([
        'order_id',
        'product_id',
        'source',
        'user_id',
      ]);
    });

    it('does nothing for orders without digital items', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o1',
        order_number: 'O',
        user_id: 'u1',
        items: [
          { product_id: 'x', product: { id: 'x', product_type: 'physical' } },
        ],
      });
      expect(await svc.grantForOrder('o1')).toEqual({
        granted: 0,
        skippedGuest: false,
      });
      expect(prisma.digitalEntitlement.upsert).not.toHaveBeenCalled();
    });

    it('does not guess an owner for a guest order: no grant, audit event for staff', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o1',
        order_number: 'ORD-9',
        user_id: null,
        email: 'g@example.com',
        items: [digitalItem()],
      });
      const res = await svc.grantForOrder('o1');
      expect(res).toEqual({ granted: 0, skippedGuest: true });
      expect(prisma.digitalEntitlement.upsert).not.toHaveBeenCalled();
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'digital.guest_order_unentitled',
          resource_id: 'o1',
        }),
      );
    });

    it('throws when the order does not exist', async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(svc.grantForOrder('nope')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('revokeForOrder', () => {
    const order = { id: 'o1', user_id: 'u1', items: [digitalItem('p1')] };

    it('revokes the entitlement and audits when nothing else covers the title', async () => {
      prisma.order.findUnique.mockResolvedValue(order);
      prisma.orderItem.count.mockResolvedValue(0);
      prisma.digitalEntitlement.updateMany.mockResolvedValue({ count: 1 });

      expect(await svc.revokeForOrder('o1')).toBe(1);
      expect(prisma.digitalEntitlement.updateMany).toHaveBeenCalledWith({
        where: { user_id: 'u1', product_id: 'p1', revoked_at: null },
        data: { revoked_at: expect.any(Date), revoked_reason: 'refunded' },
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ event_type: 'digital.entitlement_revoked' }),
      );
    });

    it('keeps access when another paid, non-refunded order of the user covers the title', async () => {
      prisma.order.findUnique.mockResolvedValue(order);
      prisma.orderItem.count.mockResolvedValue(1);

      expect(await svc.revokeForOrder('o1')).toBe(0);
      expect(prisma.digitalEntitlement.updateMany).not.toHaveBeenCalled();
    });

    it('ignores guest orders', async () => {
      prisma.order.findUnique.mockResolvedValue({ ...order, user_id: null });
      expect(await svc.revokeForOrder('o1')).toBe(0);
    });
  });

  describe('ensureForUser (self-heal)', () => {
    it('creates entitlements for paid digital orders that lack one', async () => {
      prisma.orderItem.findMany.mockResolvedValue([
        { product_id: 'p1', order_id: 'o1' },
        { product_id: 'p1', order_id: 'o2' },
        { product_id: 'p2', order_id: 'o2' },
      ]);
      prisma.digitalEntitlement.findMany.mockResolvedValue([
        { product_id: 'p1' },
      ]);
      prisma.digitalEntitlement.createMany.mockResolvedValue({ count: 1 });

      expect(await svc.ensureForUser('u1')).toBe(1);
      expect(prisma.digitalEntitlement.createMany).toHaveBeenCalledWith({
        data: [
          {
            user_id: 'u1',
            product_id: 'p2',
            order_id: 'o2',
            source: 'purchase',
          },
        ],
        skipDuplicates: true,
      });
    });

    it('does not resurrect a revoked entitlement (row exists, so it is not "missing")', async () => {
      prisma.orderItem.findMany.mockResolvedValue([
        { product_id: 'p1', order_id: 'o1' },
      ]);
      prisma.digitalEntitlement.findMany.mockResolvedValue([
        { product_id: 'p1' },
      ]); // revoked rows included
      expect(await svc.ensureForUser('u1')).toBe(0);
      expect(prisma.digitalEntitlement.createMany).not.toHaveBeenCalled();
    });

    it('only considers paid, non-refunded orders of the user', async () => {
      prisma.orderItem.findMany.mockResolvedValue([]);
      await svc.ensureForUser('u1');
      const where = prisma.orderItem.findMany.mock.calls[0][0].where;
      expect(where.order.user_id).toBe('u1');
      expect(where.order.paid_at).toEqual({ not: null });
      expect(where.order.status.notIn).toEqual(
        expect.arrayContaining(['pending', 'cancelled', 'refunded']),
      );
    });
  });

  describe('authorizeFile', () => {
    const file = {
      id: 'f1',
      product_id: 'p1',
      product: {
        id: 'p1',
        title: 'T',
        digital_download_cap: null,
        deleted_at: null,
      },
    };

    it('returns the active entitlement', async () => {
      prisma.digitalProductFile.findUnique.mockResolvedValue(file);
      prisma.digitalEntitlement.findFirst.mockResolvedValue({ id: 'e1' });
      const res = await svc.authorizeFile('u1', 'f1');
      expect(res.entitlement).toEqual({ id: 'e1' });
      expect(prisma.orderItem.findMany).not.toHaveBeenCalled();
    });

    it('self-heals once, then returns null if still not entitled', async () => {
      prisma.digitalProductFile.findUnique.mockResolvedValue(file);
      prisma.digitalEntitlement.findFirst.mockResolvedValue(null);
      prisma.orderItem.findMany.mockResolvedValue([]);
      const res = await svc.authorizeFile('u1', 'f1');
      expect(res.entitlement).toBeNull();
      expect(prisma.orderItem.findMany).toHaveBeenCalledTimes(1);
    });

    it('404s for an unknown or deleted-product file', async () => {
      prisma.digitalProductFile.findUnique.mockResolvedValue(null);
      await expect(svc.authorizeFile('u1', 'f1')).rejects.toThrow(
        NotFoundException,
      );
      prisma.digitalProductFile.findUnique.mockResolvedValue({
        ...file,
        product: { ...file.product, deleted_at: new Date() },
      });
      await expect(svc.authorizeFile('u1', 'f1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('listLibrary', () => {
    it('maps active entitlements to library items', async () => {
      prisma.orderItem.findMany.mockResolvedValue([]);
      prisma.digitalEntitlement.findMany.mockResolvedValue([
        {
          id: 'e1',
          product_id: 'p1',
          granted_at: new Date('2026-01-01'),
          product: {
            id: 'p1',
            title: 'Book',
            slug: 'book',
            digital_files: [{ id: 'f1', format: 'epub' }],
          },
        },
      ]);
      const lib = await svc.listLibrary('u1');
      expect(lib).toEqual([
        expect.objectContaining({
          productId: 'p1',
          productName: 'Book',
          files: [{ id: 'f1', format: 'epub' }],
        }),
      ]);
      expect(
        prisma.digitalEntitlement.findMany.mock.calls[0][0].where,
      ).toMatchObject({ user_id: 'u1', revoked_at: null });
    });
  });
});
