import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CAPABILITY_DEFINITIONS, requiresBackstage } from './capability-definitions';
import { CapabilitiesService } from './capabilities.service';
import { ARTICLE_ACCESS, PAGE_ACCESS, PRODUCT_ACCESS } from './content-access';
import { ArticlesService } from '../articles/articles.service';
import { PagesService } from '../pages/pages.service';
import { ProductsService } from '../products/products.service';

const labels = (path: string) =>
  [...readFileSync(join(__dirname, '../..', path), 'utf8')
    .matchAll(/name: '([a-z_.]+)',\s+category: '\w+',\s+scope: '(\w+)'/g)]
    .map((m) => `${m[1]}:${m[2]}`)
    .sort();

describe('capability access model', () => {
  const service = new CapabilitiesService({} as any);
  beforeEach(() => jest.spyOn(service, 'userHasCapability').mockResolvedValue(true));

  it('ignores a backstage capability on a customer session', async () => {
    expect(await service.can({ id: 'u', session_type: 'customer' }, 'article.create')).toBe(false);
    expect(await service.can({ id: 'u', session_type: 'backstage' }, 'article.create')).toBe(true);
  });

  it('honours moderation capabilities from either login', async () => {
    for (const cap of ['comment.moderate', 'comment.delete', 'comment.edit.any']) {
      expect(await service.can({ id: 'u', session_type: 'customer' }, cap)).toBe(true);
    }
  });

  it('refuses when there is no user', async () => {
    expect(await service.can(undefined, 'comment.moderate')).toBe(false);
  });

  it('only opens drafts through backstage capabilities', () => {
    const all = [...ARTICLE_ACCESS.all, ...ARTICLE_ACCESS.own, ...PRODUCT_ACCESS.all, ...PRODUCT_ACCESS.own, ...PAGE_ACCESS];
    expect(all.filter((c) => !requiresBackstage(c))).toEqual([]);
  });

  it('defines every capability that an endpoint requires', () => {
    const src = join(__dirname, '..');
    const required = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.controller.ts'))
      .flatMap((f) => [...readFileSync(join(src, f), 'utf8').matchAll(/@RequiresCapability\(([^)]*)\)/g)])
      .flatMap((m) => [...m[1].matchAll(/'([a-z_.]+)'/g)].map((n) => n[1]));
    const defined = new Set(CAPABILITY_DEFINITIONS.map((c) => c.name));
    expect(required.filter((c) => !defined.has(c))).toEqual([]);
  });

  it('has no capability that nothing refers to', () => {
    const src = join(__dirname, '..');
    const text = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('capability-definitions.ts') && !f.endsWith('content-access.ts'))
      .map((f) => readFileSync(join(src, f), 'utf8'))
      .join('\n');
    const content = readFileSync(join(src, 'capabilities/content-access.ts'), 'utf8');
    const unused = CAPABILITY_DEFINITIONS.map((c) => c.name).filter((n) => !text.includes(`'${n}'`) && !content.includes(`'${n}'`));
    expect(unused).toEqual([]);
  });

  // The two seed scripts keep their own copies of the list
  it.each(['scripts/seed-minimal.js', 'prisma/seed.ts'])('%s labels capabilities like the definitions', (path) => {
    expect(labels(path)).toEqual(CAPABILITY_DEFINITIONS.map((c) => `${c.name}:${c.scope}`).sort());
  });
});

describe('article publishing and drafts', () => {
  const article = { id: 'a', author_id: 'me', author_can_edit: true, admin_can_edit: true, status: 'published', visibility: 'public' };
  const prisma = { article: { findUnique: jest.fn(), findFirst: jest.fn() } };
  const service = new ArticlesService(prisma as any, {} as any, {} as any);

  it('refuses to publish without article.publish', async () => {
    await expect(service.create({ title: 't', content: '', status: 'published' } as any, 'me')).rejects.toThrow(ForbiddenException);
    prisma.article.findUnique.mockResolvedValue({ ...article, status: 'draft' });
    await expect(service.update('a', { status: 'published' } as any, 'me', true, false)).rejects.toThrow(ForbiddenException);
  });

  it('refuses to change a live article without article.publish', async () => {
    prisma.article.findUnique.mockResolvedValue(article);
    await expect(service.update('a', { title: 'new' } as any, 'me', true, false)).rejects.toThrow(ForbiddenException);
  });

  it('hides a draft from the public and from other writers', async () => {
    prisma.article.findFirst.mockResolvedValue({ ...article, status: 'draft' });
    await expect(service.findBySlug('s')).rejects.toThrow(NotFoundException);
    await expect(service.findBySlug('s', 'someone-else', false, true)).rejects.toThrow(NotFoundException);
  });
});

describe('page and product publishing', () => {
  const prisma = { page: { findUnique: jest.fn() }, pageVersion: { findUnique: jest.fn().mockResolvedValue({ title: 't', content: '' }) }, product: { findUnique: jest.fn(), findFirst: jest.fn() } };
  const pages = new PagesService(prisma as any, {} as any, {} as any);
  const products = new ProductsService(prisma as any, {} as any, {} as any, {} as any, {} as any);

  it('refuses to publish a page without page.publish', async () => {
    await expect(pages.create({ title: 't', content: '', status: 'published' } as any, 'me')).rejects.toThrow(ForbiddenException);
    prisma.page.findUnique.mockResolvedValue({ id: 'p', status: 'draft', slug: 's' });
    await expect(pages.update('p', { status: 'published' } as any, 'me', true)).rejects.toThrow(ForbiddenException);
  });

  it('refuses to change or take down a live page without page.publish', async () => {
    prisma.page.findUnique.mockResolvedValue({ id: 'p', status: 'published', slug: 's' });
    await expect(pages.update('p', { title: 'new' } as any, 'me', true)).rejects.toThrow(ForbiddenException);
    await expect(pages.restorePageVersion('p', 1, 'me')).rejects.toThrow(ForbiddenException);
  });

  it('refuses to publish or change a live product without product.publish', async () => {
    await expect(products.create({ title: 't', status: 'published' } as any)).rejects.toThrow(ForbiddenException);
    prisma.product.findUnique.mockResolvedValue({ id: 'x', status: 'draft', author_id: 'me', admin_can_edit: true });
    await expect(products.update('x', { status: 'published' } as any, 'me', true, true)).rejects.toThrow(ForbiddenException);
    prisma.product.findUnique.mockResolvedValue({ id: 'x', status: 'published', author_id: 'me', admin_can_edit: true });
    await expect(products.update('x', { title: 'new' } as any, 'me', true, true)).rejects.toThrow(ForbiddenException);
  });
});
