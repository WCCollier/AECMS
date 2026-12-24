/* eslint-disable @typescript-eslint/no-unsafe-argument -- mock-heavy spec: collaborators are hand-built `any` mocks */
import { OrdersService } from './orders.service';

function build(order: any, revoke = jest.fn().mockResolvedValue(1)) {
  const prisma: any = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({
        ...order,
        items: [],
        subtotal: 1,
        tax: 0,
        shipping: 0,
        total: 1,
      }),
    },
  };
  const auditLog: any = { log: jest.fn() };
  const encryption: any = { decrypt: jest.fn() };
  const entitlements: any = { revokeForOrder: revoke };
  const service = new OrdersService(
    prisma,
    {} as any,
    auditLog,
    {} as any,
    {} as any,
    encryption,
    entitlements,
  );
  return { service, revoke };
}

describe('OrdersService.updateStatus — library entitlements', () => {
  it('revokes when staff mark a paid order refunded', async () => {
    const { service, revoke } = build({
      id: 'o1',
      status: 'completed',
      paid_at: new Date(),
    });
    await service.updateStatus('o1', { status: 'refunded' } as any, 'staff');
    expect(revoke).toHaveBeenCalledWith('o1', 'refunded');
  });

  it('revokes when staff cancel a paid order', async () => {
    const { service, revoke } = build({
      id: 'o1',
      status: 'processing',
      paid_at: new Date(),
    });
    await service.updateStatus('o1', { status: 'cancelled' } as any, 'staff');
    expect(revoke).toHaveBeenCalledWith('o1', 'cancelled');
  });

  it('does not revoke for ordinary transitions', async () => {
    const { service, revoke } = build({
      id: 'o1',
      status: 'processing',
      paid_at: new Date(),
    });
    await service.updateStatus('o1', { status: 'shipped' } as any, 'staff');
    expect(revoke).not.toHaveBeenCalled();
  });

  it('does not revoke when the order was never paid', async () => {
    const { service, revoke } = build({
      id: 'o1',
      status: 'pending',
      paid_at: null,
    });
    await service.updateStatus('o1', { status: 'processing' } as any, 'staff');
    expect(revoke).not.toHaveBeenCalled();
  });

  it('a revoke failure never blocks the status change', async () => {
    const { service } = build(
      { id: 'o1', status: 'completed', paid_at: new Date() },
      jest.fn().mockRejectedValue(new Error('db down')),
    );
    await expect(
      service.updateStatus('o1', { status: 'refunded' } as any),
    ).resolves.toBeDefined();
  });
});
