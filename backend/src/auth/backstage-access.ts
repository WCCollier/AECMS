import type { PrismaService } from '../prisma/prisma.service';

/**
 * The single definition of "may this user use backstage?":
 * the Owner role, OR at least one backstage-scoped capability held directly
 * (user_capabilities) or through the role (role_capabilities, enabled).
 *
 * Shared by AuthService, CapabilitiesService and the 2FA guards so the answer
 * can never drift between login, token validation and the users panel.
 */
type Db = Pick<PrismaService, 'user' | 'capability'>;

export async function userHasBackstageAccess(
  prisma: Db,
  userId: string,
  roleName?: string,
): Promise<boolean> {
  let role = roleName;
  if (role === undefined) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role_name: true } });
    if (!user) return false;
    role = user.role_name;
  }
  if (role === 'owner') return true;
  const cap = await prisma.capability.findFirst({
    where: {
      scope: 'backstage',
      OR: [
        { user_capabilities: { some: { user_id: userId } } },
        { role_capabilities: { some: { role_name: role, enabled: true } } },
      ],
    },
    select: { id: true },
  });
  return cap !== null;
}

/**
 * Batched form for list views: two queries total regardless of list size.
 * Returns the set of user ids that have backstage access.
 */
export async function usersWithBackstageAccess(
  prisma: Pick<PrismaService, 'capability' | 'userCapability'>,
  users: { id: string; role_name: string }[],
): Promise<Set<string>> {
  const result = new Set<string>();
  const others = users.filter((u) => {
    if (u.role_name === 'owner') {
      result.add(u.id);
      return false;
    }
    return true;
  });
  if (others.length === 0) return result;

  const [roleRows, userRows] = await Promise.all([
    prisma.capability.findMany({
      where: {
        scope: 'backstage',
        role_capabilities: { some: { role_name: { in: [...new Set(others.map((u) => u.role_name))] }, enabled: true } },
      },
      select: { role_capabilities: { where: { enabled: true }, select: { role_name: true } } },
    }),
    prisma.userCapability.findMany({
      where: { user_id: { in: others.map((u) => u.id) }, capability: { scope: 'backstage' } },
      select: { user_id: true },
    }),
  ]);
  const rolesWithAccess = new Set(roleRows.flatMap((c) => c.role_capabilities.map((rc) => rc.role_name)));
  const usersWithDirect = new Set(userRows.map((r) => r.user_id));
  for (const u of others) {
    if (rolesWithAccess.has(u.role_name) || usersWithDirect.has(u.id)) result.add(u.id);
  }
  return result;
}
