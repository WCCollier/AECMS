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
