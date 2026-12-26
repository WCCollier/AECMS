import { canOpen } from '@/lib/adminPanels';

describe('backstage panel access', () => {
  const contributor = ['article.create', 'article.edit.own', 'article.delete.own'];

  it('shows a contributor the dashboard and Articles only', () => {
    expect(canOpen('/admin', contributor)).toBe(true);
    expect(canOpen('/admin/articles', contributor)).toBe(true);
    expect(canOpen('/admin/articles/new', contributor)).toBe(true);
    for (const path of ['/admin/products', '/admin/pages', '/admin/orders', '/admin/settings', '/admin/media']) {
      expect(canOpen(path, contributor)).toBe(false);
    }
  });

  it('judges Appearance separately from Settings', () => {
    expect(canOpen('/admin/settings/appearance', ['system.appearance'])).toBe(true);
    expect(canOpen('/admin/settings', ['system.appearance'])).toBe(false);
  });
});

describe('Users panel and two-factor management', () => {
  it('opens for user.assign_role or user.manage_mfa, alone', () => {
    expect(canOpen('/admin/users', ['user.assign_role'])).toBe(true);
    expect(canOpen('/admin/users', ['user.manage_mfa'])).toBe(true);
    expect(canOpen('/admin/users', ['article.create'])).toBe(false);
  });
});

describe('Recommendations panel', () => {
  it('opens only with recommendations.publish', () => {
    expect(canOpen('/admin/recommendations', ['recommendations.publish'])).toBe(true);
    expect(canOpen('/admin/recommendations', ['recommendations.submit'])).toBe(false);
    expect(canOpen('/admin/recommendations', ['article.create'])).toBe(false);
  });
});

describe('Sing-Along panel', () => {
  it('opens only with sing_along.publish', () => {
    expect(canOpen('/admin/sing-along', ['sing_along.publish'])).toBe(true);
    expect(canOpen('/admin/sing-along', ['sing_along.submit'])).toBe(false);
    expect(canOpen('/admin/sing-along', ['recommendations.publish'])).toBe(false);
  });
});
