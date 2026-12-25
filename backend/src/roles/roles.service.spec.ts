import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { RolesService } from './roles.service';

function build(role: any = { name: 'staff', protection: 'none' }) {
  const prisma: any = {
    role: { findUnique: jest.fn().mockResolvedValue(role) },
    capability: { findMany: jest.fn().mockResolvedValue([]) },
    roleCapability: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({}),
      createMany: jest.fn().mockResolvedValue({}),
    },
    userCapability: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findUnique: jest.fn() },
  };
  return { service: new RolesService(prisma), prisma };
}

describe('RolesService.setCapabilities — grant hardening', () => {
  it('lets the Owner set anything', async () => {
    const { service, prisma } = build();
    prisma.capability.findMany.mockResolvedValue([{ id: 'c1' }]);
    prisma.user.findUnique.mockResolvedValue({ role_name: 'owner' });
    await service.setCapabilities('staff', ['c1'], 'owner-1');
    expect(prisma.roleCapability.createMany).toHaveBeenCalled();
  });

  it('blocks a non-owner adding a capability they do not hold', async () => {
    const { service, prisma } = build();
    prisma.capability.findMany.mockImplementation(async ({ where }: any) =>
      where.id.in.map((id: string) => ({ id, name: `name-${id}`, scope: 'backstage' })),
    );
    prisma.user.findUnique.mockResolvedValue({ role_name: 'admin' });
    prisma.roleCapability.findMany.mockResolvedValue([]); // actor holds nothing (and role currently has nothing)
    await expect(service.setCapabilities('staff', ['c1'], 'admin-1')).rejects.toThrow(ForbiddenException);
    expect(prisma.roleCapability.deleteMany).not.toHaveBeenCalled();
    expect(prisma.roleCapability.createMany).not.toHaveBeenCalled();
  });

  it('lets a non-owner add capabilities they hold, and ignores ones already on the role', async () => {
    const { service, prisma } = build();
    prisma.capability.findMany.mockImplementation(async ({ where }: any) =>
      where.id.in.map((id: string) => ({ id, name: id, scope: 'customer' })),
    );
    prisma.user.findUnique.mockResolvedValue({ role_name: 'admin' });
    // 1st call: the role's current caps (c-old); 2nd call: actor's role grants (c-new)
    prisma.roleCapability.findMany
      .mockResolvedValueOnce([{ capability_id: 'c-old' }])
      .mockResolvedValueOnce([{ capability_id: 'c-new' }]);
    await service.setCapabilities('staff', ['c-old', 'c-new'], 'admin-1');
    expect(prisma.roleCapability.createMany).toHaveBeenCalled();
    // only the NEW capability was checked against the actor
    expect(prisma.roleCapability.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ capability_id: { in: ['c-new'] } }) }),
    );
  });

  it('does not require any holdings to remove capabilities', async () => {
    const { service, prisma } = build();
    prisma.roleCapability.findMany.mockResolvedValue([{ capability_id: 'c-old' }]);
    await service.setCapabilities('staff', [], 'admin-1');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.roleCapability.deleteMany).toHaveBeenCalled();
  });

  it('still rejects backstage capabilities on constrained roles and edits to full-protection roles', async () => {
    const guest = build({ name: 'guest', protection: 'constrained' });
    guest.prisma.capability.findMany.mockResolvedValue([{ id: 'c1', name: 'x', scope: 'backstage' }]);
    await expect(guest.service.setCapabilities('guest', ['c1'], 'o')).rejects.toThrow(BadRequestException);

    const owner = build({ name: 'owner', protection: 'full' });
    await expect(owner.service.setCapabilities('owner', [], 'o')).rejects.toThrow(ForbiddenException);
  });
});
