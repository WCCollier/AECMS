import { Test, TestingModule } from '@nestjs/testing';
import { CapabilitiesService } from './capabilities.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';

describe('CapabilitiesService', () => {
  let service: CapabilitiesService;
  let prisma: PrismaService;

  const mockCapability = {
    id: 'cap-1',
    name: 'article.create',
    category: 'content',
    description: 'Create articles',
    created_at: new Date(),
    updated_at: new Date(),
  };

  const mockUser = {
    id: 'user-1',
    email: 'test@example.com',
    role_name: 'admin',
  };

  const mockOwner = {
    id: 'owner-1',
    email: 'owner@example.com',
    role_name: 'owner',
  };

  const mockPrismaService = {
    capability: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    role: {
      findUnique: jest.fn(),
    },
    roleCapability: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    userCapability: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CapabilitiesService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
      ],
    }).compile();

    service = module.get<CapabilitiesService>(CapabilitiesService);
    prisma = module.get<PrismaService>(PrismaService);

    // Reset all mocks (and queued implementations) before each test
    jest.resetAllMocks();
    mockPrismaService.role.findUnique.mockResolvedValue({ name: 'admin', protection: 'none' });
  });

  describe('getAllCapabilities', () => {
    it('should return all capabilities', async () => {
      const capabilities = [mockCapability];
      mockPrismaService.capability.findMany.mockResolvedValue(capabilities);

      const result = await service.getAllCapabilities();

      expect(result).toEqual(capabilities);
      expect(prisma.capability.findMany).toHaveBeenCalledWith({
        orderBy: [{ category: 'asc' }, { name: 'asc' }],
      });
    });
  });

  describe('getRoleCapabilities', () => {
    it('should return all capabilities for owner role', async () => {
      const capabilities = [mockCapability];
      mockPrismaService.capability.findMany.mockResolvedValue(capabilities);

      const result = await service.getRoleCapabilities('owner');

      expect(result).toEqual(capabilities);
    });

    it('should return role-specific capabilities for admin role', async () => {
      const roleCapabilities = [
        { id: 'rc-1', capability: mockCapability },
      ];
      mockPrismaService.roleCapability.findMany.mockResolvedValue(
        roleCapabilities,
      );

      const result = await service.getRoleCapabilities('admin');

      expect(result).toEqual([mockCapability]);
      expect(prisma.roleCapability.findMany).toHaveBeenCalledWith({
        where: { role_name: 'admin' },
        include: { capability: true },
      });
    });

    it('should return role-specific capabilities for member role', async () => {
      mockPrismaService.roleCapability.findMany.mockResolvedValue([]);

      const result = await service.getRoleCapabilities('member');

      expect(result).toEqual([]);
    });
  });

  describe('getUserCapabilities', () => {
    it('should return all capabilities for owner user', async () => {
      const capabilities = [mockCapability];
      // Service selects role_name; mock returns it
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'owner' });
      mockPrismaService.capability.findMany.mockResolvedValue(capabilities);

      const result = await service.getUserCapabilities(mockOwner.id);

      expect(result).toEqual(capabilities);
    });

    it('should return combined role and user capabilities', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.roleCapability.findMany.mockResolvedValue([
        { capability: mockCapability },
      ]);
      mockPrismaService.userCapability.findMany.mockResolvedValue([]);

      const result = await service.getUserCapabilities(mockUser.id);

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(mockCapability);
    });

    it('should throw NotFoundException if user not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await expect(service.getUserCapabilities('invalid')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should deduplicate capabilities from role and user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.roleCapability.findMany.mockResolvedValue([
        { capability: mockCapability },
      ]);
      mockPrismaService.userCapability.findMany.mockResolvedValue([
        { capability: mockCapability },
      ]);

      const result = await service.getUserCapabilities(mockUser.id);

      expect(result).toHaveLength(1);
    });
  });

  describe('userHasCapability', () => {
    it('should return true for owner user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'owner' });

      const result = await service.userHasCapability(
        mockOwner.id,
        'article.create',
      );

      expect(result).toBe(true);
    });

    it('should return false if user not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      const result = await service.userHasCapability('invalid', 'article.create');

      expect(result).toBe(false);
    });

    it('should return false if capability not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.capability.findUnique.mockResolvedValue(null);

      const result = await service.userHasCapability(mockUser.id, 'invalid');

      expect(result).toBe(false);
    });

    it('should return true if user has capability via role', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.roleCapability.findFirst.mockResolvedValue({
        id: 'rc-1',
      });

      const result = await service.userHasCapability(
        mockUser.id,
        'article.create',
      );

      expect(result).toBe(true);
    });

    it('should return true if user has capability directly assigned', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(null);
      mockPrismaService.userCapability.findFirst.mockResolvedValue({
        id: 'uc-1',
      });

      const result = await service.userHasCapability(
        mockUser.id,
        'article.create',
      );

      expect(result).toBe(true);
    });

    it('should return false if user does not have capability', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(null);
      mockPrismaService.userCapability.findFirst.mockResolvedValue(null);

      const result = await service.userHasCapability(
        mockUser.id,
        'article.create',
      );

      expect(result).toBe(false);
    });
  });

  describe('userHasAnyCapability', () => {
    it('should return true if user has any of the capabilities', async () => {
      jest
        .spyOn(service, 'userHasCapability')
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      const result = await service.userHasAnyCapability(mockUser.id, [
        'article.create',
        'article.edit',
      ]);

      expect(result).toBe(true);
    });

    it('should return false if user has none of the capabilities', async () => {
      jest
        .spyOn(service, 'userHasCapability')
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false);

      const result = await service.userHasAnyCapability(mockUser.id, [
        'article.create',
        'article.edit',
      ]);

      expect(result).toBe(false);
    });
  });

  describe('assignCapabilityToRole', () => {
    it('should throw BadRequestException for owner role', async () => {
      await expect(
        service.assignCapabilityToRole('owner', mockCapability.id),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException if capability not found', async () => {
      mockPrismaService.capability.findUnique.mockResolvedValue(null);

      await expect(
        service.assignCapabilityToRole('admin', 'invalid'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ConflictException if already assigned', async () => {
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.roleCapability.findFirst.mockResolvedValue({
        id: 'rc-1',
      });

      await expect(
        service.assignCapabilityToRole('admin', mockCapability.id),
      ).rejects.toThrow(ConflictException);
    });

    it('should assign capability to role successfully', async () => {
      const roleCapability = {
        id: 'rc-1',
        role_name: 'admin',
        capability_id: mockCapability.id,
        capability: mockCapability,
      };
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(null);
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'owner' });
      mockPrismaService.roleCapability.create.mockResolvedValue(
        roleCapability,
      );

      const result = await service.assignCapabilityToRole(
        'admin',
        mockCapability.id,
        'owner-1',
      );

      expect(result).toEqual(roleCapability);
      expect(prisma.roleCapability.create).toHaveBeenCalled();
    });

    it('rejects roles with full protection', async () => {
      mockPrismaService.role.findUnique.mockResolvedValue({ name: 'locked', protection: 'full' });
      await expect(
        service.assignCapabilityToRole('locked', mockCapability.id, 'owner-1'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.roleCapability.create).not.toHaveBeenCalled();
    });

    it('rejects an unknown role', async () => {
      mockPrismaService.role.findUnique.mockResolvedValue(null);
      await expect(
        service.assignCapabilityToRole('nope', mockCapability.id, 'owner-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects backstage capabilities on a constrained role (Guest bypass)', async () => {
      mockPrismaService.role.findUnique.mockResolvedValue({ name: 'guest', protection: 'constrained' });
      mockPrismaService.capability.findUnique.mockResolvedValue({ ...mockCapability, scope: 'backstage' });
      await expect(
        service.assignCapabilityToRole('guest', mockCapability.id, 'owner-1'),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.roleCapability.create).not.toHaveBeenCalled();
    });

    it('allows customer capabilities on a constrained role', async () => {
      mockPrismaService.role.findUnique.mockResolvedValue({ name: 'guest', protection: 'constrained' });
      mockPrismaService.capability.findUnique.mockResolvedValue({ ...mockCapability, scope: 'customer' });
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(null);
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'owner' });
      mockPrismaService.roleCapability.create.mockResolvedValue({ id: 'rc-2' });
      await service.assignCapabilityToRole('guest', mockCapability.id, 'owner-1');
      expect(prisma.roleCapability.create).toHaveBeenCalled();
    });

    it('lets a non-owner grant only what they hold', async () => {
      mockPrismaService.capability.findUnique.mockResolvedValue({ ...mockCapability, scope: 'customer' });
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(null);
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.roleCapability.findMany.mockResolvedValue([]);
      mockPrismaService.userCapability.findMany.mockResolvedValue([]);
      mockPrismaService.capability.findMany.mockResolvedValue([{ name: 'article.create' }]);

      await expect(
        service.assignCapabilityToRole('admin', mockCapability.id, 'admin-1'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.roleCapability.create).not.toHaveBeenCalled();

      mockPrismaService.roleCapability.findMany.mockResolvedValue([{ capability_id: mockCapability.id }]);
      mockPrismaService.roleCapability.create.mockResolvedValue({ id: 'rc-3' });
      await service.assignCapabilityToRole('admin', mockCapability.id, 'admin-1');
      expect(prisma.roleCapability.create).toHaveBeenCalled();
    });

    it('refuses to grant when the acting user is unknown', async () => {
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(null);
      await expect(service.assignCapabilityToRole('admin', mockCapability.id)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('removeCapabilityFromRole', () => {
    it('should throw BadRequestException for owner role', async () => {
      await expect(
        service.removeCapabilityFromRole('owner', mockCapability.id),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException if role capability not found', async () => {
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(null);

      await expect(
        service.removeCapabilityFromRole('admin', mockCapability.id),
      ).rejects.toThrow(NotFoundException);
    });

    it('should remove capability from role successfully', async () => {
      const roleCapability = { id: 'rc-1' };
      mockPrismaService.roleCapability.findFirst.mockResolvedValue(
        roleCapability,
      );
      mockPrismaService.roleCapability.delete.mockResolvedValue(
        roleCapability,
      );

      await service.removeCapabilityFromRole('admin', mockCapability.id);

      expect(prisma.roleCapability.delete).toHaveBeenCalledWith({
        where: { id: roleCapability.id },
      });
    });
  });

  describe('assignCapabilityToUser', () => {
    it('should throw NotFoundException if user not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await expect(
        service.assignCapabilityToUser('invalid', mockCapability.id, 'granter-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException for owner user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'owner' });

      await expect(
        service.assignCapabilityToUser(mockOwner.id, mockCapability.id, 'granter-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException if capability not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.capability.findUnique.mockResolvedValue(null);

      await expect(
        service.assignCapabilityToUser(mockUser.id, 'invalid', 'granter-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ConflictException if already assigned', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.userCapability.findFirst.mockResolvedValue({
        id: 'uc-1',
      });

      await expect(
        service.assignCapabilityToUser(mockUser.id, mockCapability.id, 'granter-1'),
      ).rejects.toThrow(ConflictException);
    });

    it('should assign capability to user successfully', async () => {
      const userCapability = {
        id: 'uc-1',
        user_id: mockUser.id,
        capability_id: mockCapability.id,
        granted_by: 'granter-1',
        capability: mockCapability,
      };
      mockPrismaService.user.findUnique.mockImplementation(async ({ where }: any) =>
        where.id === 'granter-1' ? { role_name: 'owner' } : { role_name: 'admin' },
      );
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.userCapability.findFirst.mockResolvedValue(null);
      mockPrismaService.userCapability.create.mockResolvedValue(
        userCapability,
      );

      const result = await service.assignCapabilityToUser(
        mockUser.id,
        mockCapability.id,
        'granter-1',
      );

      expect(result).toEqual(userCapability);
      expect(prisma.userCapability.create).toHaveBeenCalled();
    });

    it('blocks self-grant', async () => {
      await expect(
        service.assignCapabilityToUser('granter-1', mockCapability.id, 'granter-1'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.userCapability.create).not.toHaveBeenCalled();
    });

    it('blocks a non-owner granting a capability they do not hold', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ role_name: 'admin' });
      mockPrismaService.capability.findUnique.mockResolvedValue(mockCapability);
      mockPrismaService.userCapability.findFirst.mockResolvedValue(null);
      mockPrismaService.roleCapability.findMany.mockResolvedValue([]);
      mockPrismaService.userCapability.findMany.mockResolvedValue([]);
      mockPrismaService.capability.findMany.mockResolvedValue([{ name: 'article.create' }]);
      await expect(
        service.assignCapabilityToUser(mockUser.id, mockCapability.id, 'granter-1'),
      ).rejects.toThrow(/article\.create/);
      expect(prisma.userCapability.create).not.toHaveBeenCalled();
    });
  });

  describe('removeCapabilityFromUser', () => {
    it('should throw NotFoundException if user capability not found', async () => {
      mockPrismaService.userCapability.findFirst.mockResolvedValue(null);

      await expect(
        service.removeCapabilityFromUser(mockUser.id, mockCapability.id),
      ).rejects.toThrow(NotFoundException);
    });

    it('should remove capability from user successfully', async () => {
      const userCapability = { id: 'uc-1' };
      mockPrismaService.userCapability.findFirst.mockResolvedValue(
        userCapability,
      );
      mockPrismaService.userCapability.delete.mockResolvedValue(
        userCapability,
      );

      await service.removeCapabilityFromUser(mockUser.id, mockCapability.id);

      expect(prisma.userCapability.delete).toHaveBeenCalledWith({
        where: { id: userCapability.id },
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('clears mfa_exempt when removal leaves the user without backstage access', async () => {
      mockPrismaService.userCapability.findFirst.mockResolvedValue({ id: 'uc-1' });
      mockPrismaService.userCapability.delete.mockResolvedValue({});
      mockPrismaService.user.findUnique.mockResolvedValue({ mfa_exempt: true, role_name: 'member' });
      mockPrismaService.capability.findFirst.mockResolvedValue(null);

      await service.removeCapabilityFromUser(mockUser.id, mockCapability.id);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: mockUser.id },
        data: { mfa_exempt: false },
      });
    });

    it('keeps mfa_exempt when the user still has backstage access via their role', async () => {
      mockPrismaService.userCapability.findFirst.mockResolvedValue({ id: 'uc-1' });
      mockPrismaService.userCapability.delete.mockResolvedValue({});
      mockPrismaService.user.findUnique.mockResolvedValue({ mfa_exempt: true, role_name: 'admin' });
      mockPrismaService.capability.findFirst.mockResolvedValue({ id: 'bc' });

      await service.removeCapabilityFromUser(mockUser.id, mockCapability.id);

      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });
});
