import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { requiresBackstage } from './capability-definitions';
import { userHasBackstageAccess } from '../auth/backstage-access';
import { assertActorHoldsCapabilities } from './grant-guard';
import { Capability, RoleCapability, UserCapability } from '@prisma/client';

/** Who is acting, and through which login. `req.user` satisfies this. */
export interface Principal {
  id?: string;
  session_type?: 'customer' | 'backstage';
  /** Set for AI-agent requests: the token's own capabilities, a further limit on the user's. */
  agent_caps?: string[];
}

@Injectable()
export class CapabilitiesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Owner, or holds at least one backstage-scoped capability (see auth/backstage-access). */
  hasBackstageAccess(userId: string, roleName?: string): Promise<boolean> {
    return userHasBackstageAccess(this.prisma, userId, roleName);
  }

  /**
   * Get all capabilities
   */
  async getAllCapabilities(): Promise<Capability[]> {
    return this.prisma.capability.findMany({
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
  }

  /**
   * Get capabilities for a specific role (accepts string role name)
   */
  async getRoleCapabilities(role: string): Promise<Capability[]> {
    // Owner always has all capabilities
    if (role === 'owner') {
      return this.getAllCapabilities();
    }

    const roleCapabilities = await this.prisma.roleCapability.findMany({
      where: { role_name: role },
      include: { capability: true },
    });

    return roleCapabilities.map((rc) => rc.capability);
  }

  /**
   * Get capabilities for a specific user
   * Includes both role-based and user-specific capabilities
   */
  async getUserCapabilities(userId: string): Promise<Capability[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role_name: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Owner always has all capabilities
    if (user.role_name === 'owner') {
      return this.getAllCapabilities();
    }

    // Get role capabilities
    const roleCapabilities = await this.getRoleCapabilities(user.role_name);

    // Get user-specific capabilities
    const userCapabilities = await this.prisma.userCapability.findMany({
      where: { user_id: userId },
      include: { capability: true },
    });

    // Merge and deduplicate
    const capabilityMap = new Map<string, Capability>();

    roleCapabilities.forEach((cap) => {
      capabilityMap.set(cap.id, cap);
    });

    userCapabilities.forEach((uc) => {
      capabilityMap.set(uc.capability.id, uc.capability);
    });

    return Array.from(capabilityMap.values());
  }

  /**
   * Check if a user has a specific capability
   */
  async userHasCapability(userId: string, capabilityName: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role_name: true },
    });

    if (!user) {
      return false;
    }

    // Owner always has all capabilities
    if (user.role_name === 'owner') {
      return true;
    }

    // Check if capability exists
    const capability = await this.prisma.capability.findUnique({
      where: { name: capabilityName },
    });

    if (!capability) {
      return false;
    }

    // Check role capability
    const roleCapability = await this.prisma.roleCapability.findFirst({
      where: {
        role_name: user.role_name,
        capability_id: capability.id,
      },
    });

    if (roleCapability) {
      return true;
    }

    // Check user-specific capability
    const userCapability = await this.prisma.userCapability.findFirst({
      where: {
        user_id: userId,
        capability_id: capability.id,
      },
    });

    return !!userCapability;
  }

  /**
   * Check if user has ANY of the specified capabilities (OR logic)
   */
  async userHasAnyCapability(userId: string, capabilityNames: string[]): Promise<boolean> {
    for (const capName of capabilityNames) {
      if (await this.userHasCapability(userId, capName)) {
        return true;
      }
    }
    return false;
  }

  /**
   * The check to use for a request: the user must hold the capability AND be on
   * a login that may exercise it. Backstage-scoped capabilities need a
   * backstage session; customer-scoped ones work from either.
   */
  async can(principal: Principal | null | undefined, capabilityName: string): Promise<boolean> {
    if (!principal?.id) return false;
    if (requiresBackstage(capabilityName) && principal.session_type !== 'backstage') return false;
    if (principal.agent_caps && !principal.agent_caps.includes(capabilityName)) return false;
    return this.userHasCapability(principal.id, capabilityName);
  }

  /** `can` with OR logic */
  async canAny(principal: Principal | null | undefined, capabilityNames: string[]): Promise<boolean> {
    for (const name of capabilityNames) {
      if (await this.can(principal, name)) return true;
    }
    return false;
  }

  /**
   * Check if a guest (unauthenticated) user has a capability via the guest role
   */
  async guestHasCapability(capabilityName: string): Promise<boolean> {
    const capability = await this.prisma.capability.findUnique({
      where: { name: capabilityName },
    });
    if (!capability) return false;
    const rc = await this.prisma.roleCapability.findFirst({
      where: { role_name: 'guest', capability_id: capability.id },
    });
    return !!rc;
  }

  /**
   * Check if a guest has ANY of the specified capabilities (OR logic)
   */
  async guestHasAnyCapability(capabilityNames: string[]): Promise<boolean> {
    for (const capName of capabilityNames) {
      if (await this.guestHasCapability(capName)) return true;
    }
    return false;
  }

  /**
   * Assign a capability to a role
   */
  async assignCapabilityToRole(role: string, capabilityId: string, actorId?: string): Promise<RoleCapability> {
    const roleStr = role;
    // Owner cannot have capabilities assigned (they always have all)
    if (roleStr === 'owner') {
      throw new BadRequestException('Owner role always has all capabilities');
    }

    // Same protection rules as RolesService.setCapabilities
    const roleRow = await this.prisma.role.findUnique({ where: { name: roleStr } });
    if (!roleRow) {
      throw new NotFoundException(`Role '${roleStr}' not found`);
    }
    if (roleRow.protection === 'full') {
      throw new ForbiddenException(`Cannot edit capabilities of role '${roleStr}'`);
    }

    // Verify capability exists
    const capability = await this.prisma.capability.findUnique({
      where: { id: capabilityId },
    });

    if (!capability) {
      throw new NotFoundException('Capability not found');
    }

    if (roleRow.protection === 'constrained' && capability.scope === 'backstage') {
      throw new BadRequestException(
        `Role '${roleStr}' only allows customer-scoped capabilities. '${capability.name}' is backstage-scoped.`,
      );
    }

    // Check if already assigned
    const existing = await this.prisma.roleCapability.findFirst({
      where: {
        role_name: roleStr,
        capability_id: capabilityId,
      },
    });

    if (existing) {
      throw new ConflictException('Capability already assigned to this role');
    }

    await assertActorHoldsCapabilities(this.prisma, actorId, [capabilityId]);

    return this.prisma.roleCapability.create({
      data: {
        role_name: roleStr,
        capability_id: capabilityId,
      },
      include: { capability: true },
    });
  }

  /**
   * Remove a capability from a role
   */
  async removeCapabilityFromRole(role: string, capabilityId: string): Promise<void> {
    const roleStr = role;
    // Owner cannot have capabilities removed
    if (roleStr === 'owner') {
      throw new BadRequestException('Cannot remove capabilities from Owner role');
    }

    const roleCapability = await this.prisma.roleCapability.findFirst({
      where: {
        role_name: roleStr,
        capability_id: capabilityId,
      },
    });

    if (!roleCapability) {
      throw new NotFoundException('Role capability not found');
    }

    await this.prisma.roleCapability.delete({
      where: { id: roleCapability.id },
    });
  }

  /**
   * Assign a capability to a specific user
   */
  async assignCapabilityToUser(
    userId: string,
    capabilityId: string,
    grantedBy: string,
  ): Promise<UserCapability> {
    if (grantedBy === userId) {
      throw new ForbiddenException('You cannot grant capabilities to yourself');
    }

    // Verify user exists
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role_name: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Owner doesn't need user-specific capabilities
    if (user.role_name === 'owner') {
      throw new BadRequestException('Owner role always has all capabilities');
    }

    // Verify capability exists
    const capability = await this.prisma.capability.findUnique({
      where: { id: capabilityId },
    });

    if (!capability) {
      throw new NotFoundException('Capability not found');
    }

    // Check if already assigned
    const existing = await this.prisma.userCapability.findFirst({
      where: {
        user_id: userId,
        capability_id: capabilityId,
      },
    });

    if (existing) {
      throw new ConflictException('Capability already assigned to this user');
    }

    await assertActorHoldsCapabilities(this.prisma, grantedBy, [capabilityId]);

    return this.prisma.userCapability.create({
      data: {
        user_id: userId,
        capability_id: capabilityId,
        granted_by: grantedBy,
      },
      include: { capability: true },
    });
  }

  /**
   * Remove a capability from a specific user
   */
  async removeCapabilityFromUser(userId: string, capabilityId: string): Promise<void> {
    const userCapability = await this.prisma.userCapability.findFirst({
      where: {
        user_id: userId,
        capability_id: capabilityId,
      },
    });

    if (!userCapability) {
      throw new NotFoundException('User capability not found');
    }

    await this.prisma.userCapability.delete({
      where: { id: userCapability.id },
    });

    // An MFA exemption only makes sense while the user can reach backstage
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { mfa_exempt: true, role_name: true },
    });
    if (user?.mfa_exempt && !(await this.hasBackstageAccess(userId, user.role_name))) {
      await this.prisma.user.update({ where: { id: userId }, data: { mfa_exempt: false } });
    }
  }
}
