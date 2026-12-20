import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateArticleDto, UpdateArticleDto, QueryArticlesDto } from './dto';
import { Prisma, ContentStatus, ContentVisibility } from '@prisma/client';
import { AuditLogService, diffChanges } from '../audit/audit.service';
import { MediaSyncService } from '../media/media-sync.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { STORAGE_PROVIDER } from '../storage';
import { EncryptionService } from '../encryption/encryption.service';
import { PUBLIC_USER_SELECT, toPublicUser } from '../common/public-user';
import type { StorageProvider } from '../storage';

@Injectable()
export class ArticlesService {
  private readonly logger = new Logger(ArticlesService.name);

  constructor(
    private prisma: PrismaService,
    private auditLog: AuditLogService,
    private mediaSync: MediaSyncService,
    private subscriptions: SubscriptionsService,
    @Inject(STORAGE_PROVIDER) private storageProvider: StorageProvider,
    @Optional() private encryption?: EncryptionService,
  ) {}

  private getMediaInclude() {
    return {
      media: {
        include: { media: true },
        orderBy: { order: 'asc' as const },
      },
    };
  }

  private getArticleInclude(withCounts = false) {
    return {
      author: { select: PUBLIC_USER_SELECT },
      ...this.getMediaInclude(),
      tags: { include: { tag: true } },
      ...(withCounts ? { _count: { select: { comments: true, versions: true } } } : {}),
    };
  }

  /**
   * Create a new article
   */
  async create(dto: CreateArticleDto, authorId: string, canPublish = false) {
    this.checkPublishAccess(undefined, dto.status, canPublish);
    const slug = dto.slug || this.generateSlug(dto.title);

    const existing = await this.prisma.article.findUnique({ where: { slug } });
    if (existing) {
      if (existing.deleted_at) {
        throw new ConflictException(
          `The slug "${slug}" belongs to a deleted article. Choose a different title, or ask an administrator to restore the original article.`,
        );
      }
      throw new ConflictException(`Article with slug "${slug}" already exists`);
    }

    if (dto.tag_ids?.length) {
      const tags = await this.prisma.tag.findMany({ where: { id: { in: dto.tag_ids } } });
      if (tags.length !== dto.tag_ids.length) throw new BadRequestException('One or more tags not found');
    }

    const article = await this.prisma.article.create({
      data: {
        title: dto.title,
        slug,
        content: dto.content,
        excerpt: dto.excerpt,
        status: dto.status || 'draft',
        visibility: dto.visibility || 'public',
        meta_title: dto.meta_title,
        meta_description: dto.meta_description,
        version_control_enabled: dto.version_control_enabled || false,
        author_can_edit: dto.author_can_edit ?? true,
        author_can_delete: dto.author_can_delete ?? true,
        admin_can_edit: dto.admin_can_edit ?? true,
        admin_can_delete: dto.admin_can_delete ?? true,
        author: { connect: { id: authorId } },
        published_at: dto.status === 'published' ? new Date() : null,
        tags: dto.tag_ids
          ? { create: dto.tag_ids.map((id) => ({ tag: { connect: { id } } })) }
          : undefined,
      },
      include: this.getArticleInclude(),
    });

    await this.mediaSync.syncEntityMedia('article', article.id, dto.content, dto.media_ids ?? []);

    if (dto.status === 'published') {
      await this.createVersion(article.id, dto.title, dto.content, authorId, 'Published');
    } else if (dto.version_control_enabled) {
      await this.createVersion(article.id, dto.title, dto.content, authorId, 'Initial version');
    }

    await this.auditLog.log({
      event_type: 'article.created',
      user_id: authorId,
      resource_type: 'article',
      resource_id: article.id,
      metadata: { title: dto.title, slug, status: dto.status || 'draft' },
    });

    const fresh = await this.prisma.article.findUnique({
      where: { id: article.id },
      include: this.getArticleInclude(true),
    });
    return await this.transformArticle(fresh!);
  }

  /**
   * Find all articles with filtering and pagination
   */
  async findAll(
    query: QueryArticlesDto,
    userId?: string,
    isAdmin = false,
    canDeleteOwn = false,
    canDeleteAny = false,
    seeOwn = false,
  ) {
    const {
      status, visibility, tag_id, tag, tags, tag_logic,
      exclude_tags, exclude_tag_logic,
      author_id, search, page = 1, limit = 20,
      sort_by = 'created_at', sort_order = 'desc',
      include_deleted,
    } = query;

    const skip = (page - 1) * limit;
    const where: Prisma.ArticleWhereInput = {};

    if (isAdmin && include_deleted) {
      if (canDeleteAny) {
        where.deleted_at = { not: null };
      } else if (canDeleteOwn && userId) {
        where.deleted_at = { not: null };
        where.author_id = userId;
      } else {
        where.deleted_at = null; // no delete capability — fall back to normal listing
      }
    } else {
      where.deleted_at = null;
    }

    // Without access to drafts: published only (plus your own, if you write).
    const deletedView = !!include_deleted && (canDeleteAny || canDeleteOwn);
    const published: Prisma.ArticleWhereInput = {
      status: ContentStatus.published,
      visibility: userId
        ? { in: [ContentVisibility.public, ContentVisibility.logged_in_only] }
        : ContentVisibility.public,
    };
    if (!isAdmin && !deletedView) {
      if (seeOwn && userId) {
        where.AND = [{ OR: [published, { author_id: userId }] }];
        if (status) where.status = status;
        if (visibility) where.visibility = visibility;
      } else {
        Object.assign(where, published);
      }
    } else {
      if (status) where.status = status;
      if (visibility) where.visibility = visibility;
    }

    if (tags) {
      const slugs = tags.split(',').map((s) => s.trim()).filter(Boolean);
      if (slugs.length === 1) {
        where.tags = { some: { tag: { slug: slugs[0] } } };
      } else if (slugs.length > 1) {
        if (tag_logic === 'or') {
          where.tags = { some: { tag: { slug: { in: slugs } } } };
        } else {
          where.AND = [
            ...((where.AND as any[]) ?? []),
            ...slugs.map((slug) => ({ tags: { some: { tag: { slug } } } })),
          ];
        }
      }
    } else if (tag_id) {
      where.tags = { some: { tag_id } };
    } else if (tag) {
      where.tags = { some: { tag: { slug: tag } } };
    }

    if (exclude_tags) {
      const excludeSlugs = exclude_tags.split(',').map((s) => s.trim()).filter(Boolean);
      if (excludeSlugs.length > 0) {
        if (exclude_tag_logic === 'all') {
          where.NOT = {
            AND: excludeSlugs.map((slug) => ({ tags: { some: { tag: { slug } } } })),
          };
        } else {
          where.NOT = { tags: { some: { tag: { slug: { in: excludeSlugs } } } } };
        }
      }
    }

    if (author_id) where.author_id = author_id;

    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { excerpt: { contains: search, mode: 'insensitive' } },
        { content: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [articles, total] = await Promise.all([
      this.prisma.article.findMany({
        where, skip, take: limit,
        orderBy: { [sort_by]: sort_order },
        include: {
          ...this.getArticleInclude(),
          _count: { select: { comments: true } },
        },
      }),
      this.prisma.article.count({ where }),
    ]);

    return {
      data: await Promise.all(articles.map((a) => this.transformArticle(a))),
      meta: { total, page, limit, total_pages: Math.ceil(total / limit) },
    };
  }

  /**
   * Find article by ID
   */
  async findById(id: string, userId?: string, isAdmin = false, seeOwn = false) {
    const article = await this.prisma.article.findFirst({
      where: { id, deleted_at: null },
      include: this.getArticleInclude(true),
    });
    if (!article) throw new NotFoundException('Article not found');
    this.checkVisibilityAccess(article, userId, isAdmin || (seeOwn && article.author_id === userId));
    return await this.transformArticle(article);
  }

  /**
   * Find article by slug
   */
  async findBySlug(slug: string, userId?: string, isAdmin = false, seeOwn = false) {
    const article = await this.prisma.article.findFirst({
      where: { slug, deleted_at: null },
      include: this.getArticleInclude(true),
    });
    if (!article) throw new NotFoundException('Article not found');
    this.checkVisibilityAccess(article, userId, isAdmin || (seeOwn && article.author_id === userId));
    return await this.transformArticle(article);
  }

  /**
   * Update article
   */
  async update(
    id: string,
    dto: UpdateArticleDto,
    userId: string,
    canEditOwn = false,
    canEditAny = false,
    canPublish = false,
  ) {
    const article = await this.prisma.article.findUnique({ where: { id } });
    if (!article) throw new NotFoundException('Article not found');
    this.checkEditAccess(article, userId, canEditOwn, canEditAny);
    this.checkPublishAccess(article.status, dto.status, canPublish);

    if (dto.slug && dto.slug !== article.slug) {
      const existing = await this.prisma.article.findUnique({ where: { slug: dto.slug } });
      if (existing) {
        if (existing.deleted_at) {
          throw new ConflictException(
            `The slug "${dto.slug}" belongs to a deleted article. Choose a different title, or ask an administrator to restore the original article.`,
          );
        }
        throw new ConflictException(`Article with slug "${dto.slug}" already exists`);
      }
    }

    let published_at = article.published_at;
    if (dto.status === ContentStatus.published && article.status !== ContentStatus.published) {
      published_at = new Date();
    }

    const updateData: Prisma.ArticleUpdateInput = {
      title: dto.title,
      slug: dto.slug,
      content: dto.content,
      excerpt: dto.excerpt,
      status: dto.status,
      visibility: dto.visibility,
      meta_title: dto.meta_title,
      meta_description: dto.meta_description,
      version_control_enabled: dto.version_control_enabled,
      author_can_edit: dto.author_can_edit,
      author_can_delete: dto.author_can_delete,
      admin_can_edit: dto.admin_can_edit,
      admin_can_delete: dto.admin_can_delete,
      published_at,
    };

    if (dto.tag_ids !== undefined) {
      await this.prisma.articleTag.deleteMany({ where: { article_id: id } });
      if (dto.tag_ids.length > 0) {
        updateData.tags = {
          create: dto.tag_ids.map((tagId) => ({ tag: { connect: { id: tagId } } })),
        };
      }
    }

    await this.prisma.article.update({ where: { id }, data: updateData });

    const freshContent = dto.content ?? article.content;
    await this.mediaSync.syncEntityMedia('article', id, freshContent, dto.media_ids ?? (article as any).media?.map((m: any) => m.media_id) ?? []);

    const isPublishing = dto.status === ContentStatus.published && article.status !== ContentStatus.published;
    const isUpdatingPublished = article.status === ContentStatus.published;
    if (isPublishing || isUpdatingPublished) {
      const summary = (dto as any).change_summary ?? (isPublishing ? 'Published' : 'Updated');
      await this.createVersion(id, dto.title ?? article.title, dto.content ?? article.content, userId, summary);
    }

    const eventType = isPublishing ? 'article.published'
      : dto.status === 'archived' && article.status === ContentStatus.published ? 'article.unpublished'
      : 'article.updated';
    const diff = diffChanges(article as any, dto as any);
    await this.auditLog.log({
      event_type: eventType,
      user_id: userId,
      resource_type: 'article',
      resource_id: id,
      changes: Object.keys(diff.before).length ? diff : undefined,
    });

    if (isPublishing) {
      this.subscriptions.notifyNewArticle(id).catch((err) =>
        this.logger.error('Failed to send new article notifications', err),
      );
    }

    const updated = await this.prisma.article.findUnique({
      where: { id },
      include: this.getArticleInclude(true),
    });
    return await this.transformArticle(updated!);
  }

  /**
   * Soft-delete article (sets deleted_at; preserves versions and audit trail)
   */
  async remove(id: string, userId: string, canDeleteOwn = false, canDeleteAny = false) {
    const article = await this.prisma.article.findFirst({ where: { id, deleted_at: null } });
    if (!article) throw new NotFoundException('Article not found');
    this.checkDeleteAccess(article, userId, canDeleteOwn, canDeleteAny);
    await this.prisma.article.update({ where: { id }, data: { deleted_at: new Date() } });
    await this.auditLog.log({
      event_type: 'article.deleted',
      user_id: userId,
      resource_type: 'article',
      resource_id: id,
      metadata: { title: article.title, slug: article.slug },
    });
  }

  /**
   * Restore a soft-deleted article (clears deleted_at, reverts to draft)
   */
  async restore(id: string, userId: string, canDeleteOwn = false, canDeleteAny = false) {
    const article = await this.prisma.article.findFirst({ where: { id, deleted_at: { not: null } } });
    if (!article) throw new NotFoundException('Deleted article not found');
    if (!canDeleteAny && !canDeleteOwn) {
      throw new ForbiddenException('You do not have permission to restore this article');
    }
    if (!canDeleteAny && canDeleteOwn && article.author_id !== userId) {
      throw new ForbiddenException('You can only restore your own articles');
    }
    await this.prisma.article.update({
      where: { id },
      data: { deleted_at: null, status: 'draft' },
    });
    await this.auditLog.log({
      event_type: 'article.updated',
      user_id: userId,
      resource_type: 'article',
      resource_id: id,
      metadata: { title: article.title, action: 'restored_from_trash' },
    });
  }

  async getVersions(articleId: string, page = 1, limit = 20) {
    const article = await this.prisma.article.findUnique({ where: { id: articleId } });
    if (!article) throw new NotFoundException('Article not found');
    const skip = (page - 1) * limit;
    const [versions, total] = await Promise.all([
      this.prisma.articleVersion.findMany({
        where: { article_id: articleId },
        orderBy: { version_number: 'desc' },
        skip,
        take: limit,
        select: { id: true, version_number: true, title: true, change_summary: true, created_by: true, created_at: true },
      }),
      this.prisma.articleVersion.count({ where: { article_id: articleId } }),
    ]);
    return { data: versions, meta: { total, page, limit, total_pages: Math.ceil(total / limit) } };
  }

  async getVersion(articleId: string, versionNumber: number) {
    const version = await this.prisma.articleVersion.findUnique({
      where: { article_id_version_number: { article_id: articleId, version_number: versionNumber } },
    });
    if (!version) throw new NotFoundException('Version not found');
    return version;
  }

  async restoreVersion(articleId: string, versionNumber: number, userId: string, canPublish = false) {
    const version = await this.getVersion(articleId, versionNumber);
    const article = await this.prisma.article.findUnique({ where: { id: articleId } });
    if (!article) throw new NotFoundException('Article not found');
    // Restoring sets the article back to draft, which takes a live article down
    this.checkPublishAccess(article.status, undefined, canPublish);

    await this.prisma.article.update({
      where: { id: articleId },
      data: { title: version.title, content: version.content, status: 'draft' },
    });

    await this.createVersion(articleId, version.title, version.content, userId, `Restored from version ${versionNumber}`);
    await this.auditLog.log({
      event_type: 'article.updated',
      user_id: userId,
      resource_type: 'article',
      resource_id: articleId,
      metadata: { restored_from_version: versionNumber },
    });

    const updated = await this.prisma.article.findUnique({ where: { id: articleId }, include: this.getArticleInclude(true) });
    return await this.transformArticle(updated!);
  }

  private generateSlug(title: string): string {
    return title
      .toLowerCase().trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .substring(0, 200);
  }

  private async createVersion(articleId: string, title: string, content: string, createdBy: string, summary: string) {
    const last = await this.prisma.articleVersion.findFirst({
      where: { article_id: articleId },
      orderBy: { version_number: 'desc' },
    });
    const versionNumber = last ? last.version_number + 1 : 1;
    await this.prisma.articleVersion.create({
      data: { article: { connect: { id: articleId } }, version_number: versionNumber, title, content, created_by: createdBy, change_summary: summary },
    });
    await this.prisma.article.update({ where: { id: articleId }, data: { current_version: versionNumber } });
  }

  private checkVisibilityAccess(article: any, userId?: string, isAdmin = false) {
    if (isAdmin) return;
    if (article.status !== ContentStatus.published) throw new NotFoundException('Article not found');
    if (article.visibility === ContentVisibility.admin_only) throw new ForbiddenException('Access denied');
    if (article.visibility === ContentVisibility.logged_in_only && !userId) throw new ForbiddenException('Login required');
  }

  async assertEditAccess(id: string, userId: string, canEditOwn: boolean, canEditAny: boolean) {
    const article = await this.prisma.article.findUnique({ where: { id } });
    if (!article) throw new NotFoundException('Article not found');
    this.checkEditAccess(article, userId, canEditOwn, canEditAny);
  }

  /** Changing what the public sees (going live, or altering a live article) needs article.publish. */
  private checkPublishAccess(current: string | undefined, next: string | undefined, canPublish: boolean) {
    if (canPublish) return;
    if (current === ContentStatus.published || next === ContentStatus.published) {
      throw new ForbiddenException('Publishing, or changing a published article, requires the article.publish capability');
    }
  }

  private checkEditAccess(article: any, userId: string, canEditOwn: boolean, canEditAny: boolean) {
    if (canEditAny && article.admin_can_edit) return;
    if (canEditOwn && article.author_id === userId && article.author_can_edit) return;
    throw new ForbiddenException('You do not have permission to edit this article');
  }

  private checkDeleteAccess(article: any, userId: string, canDeleteOwn: boolean, canDeleteAny: boolean) {
    if (canDeleteAny && article.admin_can_delete) return;
    if (canDeleteOwn && article.author_id === userId && article.author_can_delete) return;
    throw new ForbiddenException('You do not have permission to delete this article');
  }

  private async mediaUrl(filePath: string | null | undefined): Promise<string | null> {
    if (!filePath) return null;
    return this.storageProvider.getUrl(filePath);
  }

  private async transformArticle(article: any) {
    const mediaItems = await Promise.all((article.media || []).map(async (am: any) => ({
      id: am.media.id,
      url: await this.mediaUrl(am.media.file_path),
      order: am.order,
      is_primary: am.is_primary,
      alt_text: am.media.alt_text ?? null,
    })));

    const primaryMedia = mediaItems.find((m: any) => m.is_primary) ?? mediaItems[0] ?? null;

    return {
      ...article,
      author: await toPublicUser(article.author, this.encryption),
      media: mediaItems,
      featured_image_url: primaryMedia?.url ?? null,
      tags: article.tags?.map((at: any) => at.tag) || [],
      comment_count: article._count?.comments || 0,
      version_count: article._count?.versions || 0,
    };
  }
}
