/**
 * Which capabilities open which backstage panel. The sidebar, direct URL access
 * and the dashboard all read this list: a panel is visible only to someone who
 * holds at least one of its capabilities.
 */
export const ADMIN_PANELS: Record<string, readonly string[]> = {
  '/admin/products': ['product.create', 'product.edit.own', 'product.edit', 'product.delete.own', 'product.delete', 'product.publish', 'digital.deliver'],
  '/admin/articles': ['article.create', 'article.edit.own', 'article.edit.any', 'article.delete.own', 'article.delete.any', 'article.publish'],
  '/admin/tags': ['tag.edit'],
  '/admin/recommendations': ['recommendations.publish'],
  '/admin/sing-along': ['sing_along.publish'],
  '/admin/pages': ['page.create', 'page.edit', 'page.delete', 'page.publish'],
  '/admin/mul-converter': ['mul.convert'],
  '/admin/media': ['media.upload', 'media.delete', 'media.manage'],
  '/admin/orders': ['order.view.all'],
  '/admin/shop-config': ['shop.configure'],
  '/admin/tax-report': ['shop.configure'],
  '/admin/users': ['user.assign_role', 'user.manage_mfa'],
  '/admin/roles': ['role.manage'],
  '/admin/registrations': ['registration.approve', 'registration.configure'],
  '/admin/broadcasts': ['broadcast.send'],
  '/admin/audit-log': ['system.view_audit'],
  '/admin/domains': ['domain.manage'],
  '/admin/agent-tokens': ['agent.token.manage'],
  '/admin/settings/appearance': ['system.appearance'],
  '/admin/settings': [
    'system.configure.general',
    'system.configure.email',
    'system.configure.payments',
    'system.configure.storage',
    'broadcast.config',
  ],
  '/admin/maintenance': ['article.edit.any', 'product.edit'],
};

/** May a user with these capabilities open this backstage path? The dashboard is open to all. */
export function canOpen(pathname: string, userCaps: readonly string[]): boolean {
  // Longest match first, so /admin/settings/appearance is not judged as /admin/settings
  const panel = Object.keys(ADMIN_PANELS)
    .filter((p) => pathname === p || pathname.startsWith(`${p}/`))
    .sort((a, b) => b.length - a.length)[0];
  return !panel || ADMIN_PANELS[panel].some((c) => userCaps.includes(c));
}
