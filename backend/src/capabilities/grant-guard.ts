import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * "You can grant only what you hold": a non-Owner actor may not hand out a
 * capability they do not have themselves (via role or direct grant).
 * Owner holds everything implicitly.
 */
export async function assertActorHoldsCapabilities(
  prisma: Pick<PrismaService, 'user' | 'roleCapability' | 'userCapability' | 'capability'>,
  actorId: string | undefined,
  capabilityIds: string[],
): Promise<void> {
  if (capabilityIds.length === 0) return;
  if (!actorId) throw new ForbiddenException('Cannot determine who is granting these capabilities');

  const actor = await prisma.user.findUnique({ where: { id: actorId }, select: { role_name: true } });
  if (!actor) throw new ForbiddenException('Granting user not found');
  if (actor.role_name === 'owner') return;

  const [viaRole, viaUser] = await Promise.all([
    prisma.roleCapability.findMany({
      where: { role_name: actor.role_name, enabled: true, capability_id: { in: capabilityIds } },
      select: { capability_id: true },
    }),
    prisma.userCapability.findMany({
      where: { user_id: actorId, capability_id: { in: capabilityIds } },
      select: { capability_id: true },
    }),
  ]);
  const held = new Set([...viaRole.map((r) => r.capability_id), ...viaUser.map((r) => r.capability_id)]);
  const missingIds = [...new Set(capabilityIds)].filter((id) => !held.has(id));
  if (missingIds.length === 0) return;

  const missing = await prisma.capability.findMany({ where: { id: { in: missingIds } }, select: { name: true } });
  const names = missing.map((c) => c.name).join(', ') || missingIds.join(', ');
  throw new ForbiddenException(`You can only grant capabilities you hold yourself (missing: ${names})`);
}
