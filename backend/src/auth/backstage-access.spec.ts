import { userHasBackstageAccess, usersWithBackstageAccess } from './backstage-access';

describe('userHasBackstageAccess', () => {
  const prisma: any = { user: { findUnique: jest.fn() }, capability: { findFirst: jest.fn() } };
  beforeEach(() => jest.resetAllMocks());

  it('is true for the Owner without querying capabilities', async () => {
    await expect(userHasBackstageAccess(prisma, 'u', 'owner')).resolves.toBe(true);
    expect(prisma.capability.findFirst).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('loads the role when not supplied', async () => {
    prisma.user.findUnique.mockResolvedValue({ role_name: 'owner' });
    await expect(userHasBackstageAccess(prisma, 'u')).resolves.toBe(true);
  });

  it('is false for an unknown user', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(userHasBackstageAccess(prisma, 'u')).resolves.toBe(false);
  });

  it('checks user grants and enabled role grants for backstage-scoped capabilities', async () => {
    prisma.capability.findFirst.mockResolvedValue({ id: 'c' });
    await expect(userHasBackstageAccess(prisma, 'u', 'admin')).resolves.toBe(true);
    expect(prisma.capability.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          scope: 'backstage',
          OR: [
            { user_capabilities: { some: { user_id: 'u' } } },
            { role_capabilities: { some: { role_name: 'admin', enabled: true } } },
          ],
        },
      }),
    );
  });

  it('is false when no backstage capability matches', async () => {
    prisma.capability.findFirst.mockResolvedValue(null);
    await expect(userHasBackstageAccess(prisma, 'u', 'member')).resolves.toBe(false);
  });
});

describe('usersWithBackstageAccess', () => {
  it('skips all queries when everyone is an Owner', async () => {
    const prisma: any = { capability: { findMany: jest.fn() }, userCapability: { findMany: jest.fn() } };
    const set = await usersWithBackstageAccess(prisma, [{ id: 'o', role_name: 'owner' }]);
    expect([...set]).toEqual(['o']);
    expect(prisma.capability.findMany).not.toHaveBeenCalled();
  });

  it('resolves role and direct grants in one round of two queries', async () => {
    const prisma: any = {
      capability: { findMany: jest.fn().mockResolvedValue([{ role_capabilities: [{ role_name: 'admin' }] }]) },
      userCapability: { findMany: jest.fn().mockResolvedValue([{ user_id: 'direct' }]) },
    };
    const set = await usersWithBackstageAccess(prisma, [
      { id: 'a', role_name: 'admin' },
      { id: 'm', role_name: 'member' },
      { id: 'direct', role_name: 'member' },
    ]);
    expect([...set].sort()).toEqual(['a', 'direct']);
    expect(prisma.capability.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.userCapability.findMany).toHaveBeenCalledTimes(1);
  });
});
