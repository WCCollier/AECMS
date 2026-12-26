import { Test, TestingModule } from '@nestjs/testing';
import { PagesService } from './pages.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { MediaSyncService } from '../media/media-sync.service';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

describe('PagesService', () => {
  let service: PagesService;

  const mockPrisma = {
    page: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    pageVersion: {
      findFirst: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      findUnique: jest.fn(),
    },
  };

  const mockAuditLog = { log: jest.fn() };
  const mockMediaSync = { syncEntityMedia: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PagesService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditLogService, useValue: mockAuditLog },
        { provide: MediaSyncService, useValue: mockMediaSync },
      ],
    }).compile();

    service = module.get<PagesService>(PagesService);
    jest.clearAllMocks();
  });

  describe('create — reserved slug validation', () => {
    const RESERVED = ['shop', 'articles', 'cart', 'checkout', 'account', 'order-confirmation', 'admin', 'auth', 'api', 'get', 'confirm-delivery'];

    it.each(RESERVED)('throws ConflictException for reserved slug "%s"', async (slug) => {
      await expect(
        service.create({ title: 'Test', content: '{}', slug }, 'user-1'),
      ).rejects.toThrow(ConflictException);
    });

    it('throws ConflictException when auto-generated slug matches a reserved word', async () => {
      await expect(
        service.create({ title: 'Shop', content: '{}' }, 'user-1'),
      ).rejects.toThrow(ConflictException);
    });

    it('does not throw for a non-reserved slug that is unique', async () => {
      mockPrisma.page.findFirst.mockResolvedValue(null);
      mockPrisma.page.create.mockResolvedValue({
        id: 'p-1', title: 'About', slug: 'about', content: '{}',
        status: 'draft', visibility: 'public', template: null,
        parent_id: null, nav_order: 0, show_in_nav: true, published_at: null,
        meta_title: null, meta_description: null,
        author_can_edit: true, author_can_delete: true,
        admin_can_edit: true, admin_can_delete: true,
        created_at: new Date(), updated_at: new Date(),
        parent: null, children: [],
      });

      await expect(
        service.create({ title: 'About', content: '{}', slug: 'about' }, 'user-1'),
      ).resolves.toBeDefined();
    });

    it('throws ConflictException when slug already exists at same level', async () => {
      mockPrisma.page.findFirst.mockResolvedValue({ id: 'existing', slug: 'about' });

      await expect(
        service.create({ title: 'About', content: '{}', slug: 'about' }, 'user-1'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('update — reserved slug validation', () => {
    const existingPage = {
      id: 'p-1', title: 'About', slug: 'about', content: '{}',
      status: 'draft', visibility: 'public', template: null,
      parent_id: null, nav_order: 0, show_in_nav: true, published_at: null,
      author_can_edit: true, author_can_delete: true,
      admin_can_edit: true, admin_can_delete: true,
      created_at: new Date(), updated_at: new Date(),
    };

    it('throws ConflictException when changing slug to a reserved word', async () => {
      mockPrisma.page.findUnique.mockResolvedValue(existingPage);

      await expect(
        service.update('p-1', { slug: 'admin' }, 'user-1', true),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('getNavItems — visibility filtering', () => {
    const nestedWheres = () => {
      const args = mockPrisma.page.findMany.mock.calls[0][0];
      const l2 = args.select.children.where;
      const l3 = args.select.children.select.children.where;
      return { root: args.where, l2, l3 };
    };

    it('limits guests to public at every level', async () => {
      mockPrisma.page.findMany.mockResolvedValue([]);
      await service.getNavItems();
      const { root, l2, l3 } = nestedWheres();
      expect(root.visibility).toBe('public');
      expect(l2).toEqual({ status: 'published', show_in_nav: true, deleted_at: null, visibility: 'public' });
      expect(l3).toEqual({ status: 'published', show_in_nav: true, deleted_at: null, visibility: 'public' });
    });

    it('allows public + logged_in_only for logged-in users at every level', async () => {
      mockPrisma.page.findMany.mockResolvedValue([]);
      await service.getNavItems('user-1');
      const { root, l2, l3 } = nestedWheres();
      const expected = { in: ['public', 'logged_in_only'] };
      expect(root.visibility).toEqual(expected);
      expect(l2.visibility).toEqual(expected);
      expect(l3.visibility).toEqual(expected);
      expect(l2.visibility).not.toBe(l3.visibility);
    });
  });

  describe('findBySlug', () => {
    it('throws NotFoundException for unknown slug', async () => {
      mockPrisma.page.findFirst.mockResolvedValue(null);
      await expect(service.findBySlug('nonexistent')).rejects.toThrow(NotFoundException);
    });

    it('returns the page for a known published slug', async () => {
      const page = {
        id: 'p-1', title: 'About', slug: 'about', content: '{}',
        status: 'published', visibility: 'public', template: null,
        parent_id: null, nav_order: 0, show_in_nav: true, published_at: new Date(),
        created_at: new Date(), updated_at: new Date(),
        parent: null, children: [],
      };
      mockPrisma.page.findFirst.mockResolvedValue(page);
      const result = await service.findBySlug('about');
      expect(result.slug).toBe('about');
    });
  });

  describe('module-backed pages', () => {
    const modulePage = {
      id: 'm-1', title: 'Recs', slug: 'recommendations', content: '{}',
      status: 'published', visibility: 'public', template: 'full-width',
      parent_id: null, nav_order: 0, show_in_nav: false, published_at: new Date(),
      module_key: 'recommendations', children: [],
      author_can_edit: true, author_can_delete: true,
      admin_can_edit: true, admin_can_delete: true,
      created_at: new Date(), updated_at: new Date(),
    };

    it('no longer reserves the "recommendations" slug (it is a normal CMS page now)', async () => {
      mockPrisma.page.findFirst.mockResolvedValue(null);
      mockPrisma.page.create.mockResolvedValue({ ...modulePage, module_key: null });
      await expect(
        service.create({ title: 'Recommendations', content: '{}', slug: 'recommendations' }, 'user-1', true),
      ).resolves.toBeDefined();
    });

    it('refuses to delete a module-backed page', async () => {
      mockPrisma.page.findUnique.mockResolvedValue(modulePage);
      await expect(service.remove('m-1', 'u', true)).rejects.toThrow(BadRequestException);
      expect(mockPrisma.page.delete).not.toHaveBeenCalled();
    });

    it('refuses to change content or template', async () => {
      mockPrisma.page.findUnique.mockResolvedValue(modulePage);
      await expect(service.update('m-1', { content: '{"x":1}' }, 'u', true, true)).rejects.toThrow(BadRequestException);
      await expect(service.update('m-1', { template: 'sidebar' }, 'u', true, true)).rejects.toThrow(BadRequestException);
      expect(mockPrisma.page.update).not.toHaveBeenCalled();
    });

    it('allows route, title, visibility, nav and SEO edits, and ignores module_key in the body', async () => {
      mockPrisma.page.findUnique.mockResolvedValue(modulePage);
      mockPrisma.page.findFirst.mockResolvedValue(null);
      mockPrisma.page.update.mockResolvedValue({ ...modulePage, slug: 'indie-recs' });
      mockPrisma.pageVersion.findFirst.mockResolvedValue(null);
      const res = await service.update(
        'm-1',
        { slug: 'indie-recs', title: 'T', visibility: 'logged_in_only', show_in_nav: true, meta_title: 'x', content: '{}', module_key: 'hax' } as any,
        'u', true, true,
      );
      const data = mockPrisma.page.update.mock.calls[0][0].data;
      expect(data.slug).toBe('indie-recs');
      expect(data).not.toHaveProperty('module_key');
      expect(res.module_key).toBe('recommendations');
    });

    it('exposes module_key on responses', async () => {
      mockPrisma.page.findFirst.mockResolvedValue(modulePage);
      const res = await service.findByPath(['recommendations']);
      expect(res.module_key).toBe('recommendations');
    });
  });
});
