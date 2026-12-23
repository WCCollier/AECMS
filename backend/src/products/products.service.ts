import {
  Injectable,
  Inject,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
  UnprocessableEntityException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateProductDto, UpdateProductDto, QueryProductsDto } from './dto';
import { Prisma, ContentVisibility } from '@prisma/client';
import { AuditLogService, diffChanges } from '../audit/audit.service';
import { MediaSyncService } from '../media/media-sync.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { STORAGE_PROVIDER } from '../storage';
import type { StorageProvider } from '../storage';
import { PUBLIC_USER_SELECT, toPublicUser } from '../common/public-user';

@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);

  constructor(
    private prisma: PrismaService,
    private auditLog: AuditLogService,
    private mediaSync: MediaSyncService,
    private subscriptions: SubscriptionsService,
    @Inject(STORAGE_PROVIDER) private storageProvider: StorageProvider,
  ) {}

  /**
   * Create a new product
   */
  /** The creator becomes the author; only someone who can edit any product may name another author. */
  async create(dto: CreateProductDto, canPublish = false, creatorId: string | null = null, canEditAny = false) {
    this.checkPublishAccess(undefined, dto.status, canPublish);
    // Generate slug if not provided
    const slug = dto.slug || this.generateSlug(dto.title);

    // Check if slug already exists among active (non-deleted) products
    const existingSlug = await this.prisma.product.findFirst({ where: { slug, deleted_at: null } });
    if (existingSlug) {
      throw new ConflictException(`Product with slug "${slug}" already exists`);
    }

    // Resolve SKU: use provided value, or auto-generate from slug
    const sku = dto.sku ? dto.sku : await this.generateUniqueSku(slug, dto.product_type || 'physical');

    // Check if SKU already exists among non-deleted products
    if (dto.sku) {
      const existingSku = await this.prisma.product.findFirst({ where: { sku, deleted_at: null } });
      if (existingSku) {
        throw new ConflictException(`Product with SKU "${sku}" already exists`);
      }
    }

    // Warn if reusing a slug or SKU that belonged to a deleted product
    const warnings: string[] = [];
    const [deletedSlug, deletedSku] = await Promise.all([
      this.prisma.product.findFirst({
        where: { deleted_at: { not: null }, slug: { endsWith: `__${slug}` } },
      }),
      sku ? this.prisma.product.findFirst({
        where: { deleted_at: { not: null }, sku: { endsWith: `__${sku}` } },
      }) : Promise.resolve(null),
    ]);
    if (deletedSlug) {
      warnings.push(`The slug "${slug}" was previously used by a deleted product. You may be recreating similar content.`);
    }
    if (deletedSku) {
      warnings.push(`The SKU "${sku}" was previously used by a deleted product. You may be recreating similar content.`);
    }

    // Validate tags exist
    if (dto.tag_ids && dto.tag_ids.length > 0) {
      const tags = await this.prisma.tag.findMany({
        where: { id: { in: dto.tag_ids } },
      });
      if (tags.length !== dto.tag_ids.length) {
        throw new BadRequestException('One or more tags not found');
      }
    }

    // Create product with relationships
    const product = await this.prisma.product.create({
      data: {
        title: dto.title,
        slug,
        description: dto.description,
        short_description: dto.short_description,
        price: dto.price,
        compare_at_price: dto.compare_at_price ?? null,
        sku,
        stock_quantity: (dto.product_type === 'service' || dto.product_type === 'digital') ? null : (dto.stock_quantity ?? 0),
        stock_status: dto.stock_status || (dto.product_type === 'service' ? 'available' : 'in_stock'),
        status: dto.status || 'draft',
        visibility: dto.visibility || 'public',
        // Digital products are members-only (FR-021): never guest-purchaseable.
        guest_purchaseable: dto.product_type === 'digital' ? false : (dto.guest_purchaseable ?? false),
        digital_download_cap: dto.product_type === 'digital' ? (dto.digital_download_cap ?? null) : null,
        product_type: dto.product_type || 'physical',
        author_id: canEditAny ? (dto.author_id ?? creatorId) : creatorId,
        og_image_url: dto.og_image_url ?? null,
        meta_title: dto.meta_title,
        meta_description: dto.meta_description,
        isbn: dto.isbn ?? null,
        book_format: dto.book_format ?? null,
        page_count: dto.page_count ?? null,
        publisher: dto.publisher ?? null,
        amazon_url: dto.amazon_url ?? null,
        goodreads_url: dto.goodreads_url ?? null,
        stripe_tax_code: dto.stripe_tax_code ?? null,
        shipping_override: dto.shipping_override ?? null,
        author_can_edit: dto.author_can_edit ?? true,
        author_can_delete: dto.author_can_delete ?? true,
        admin_can_edit: dto.admin_can_edit ?? true,
        admin_can_delete: dto.admin_can_delete ?? true,
        published_at: dto.status === 'published' ? new Date() : null,
        tags: dto.tag_ids
          ? {
              create: dto.tag_ids.map((tagId) => ({
                tag: { connect: { id: tagId } },
              })),
            }
          : undefined,
      },
      include: this.getProductIncludes(),
    });

    await this.mediaSync.syncEntityMedia('product', product.id, dto.description ?? '', dto.media_ids ?? []);
    const fresh = await this.prisma.product.findUnique({
      where: { id: product.id },
      include: this.getProductIncludes(),
    });
    const result = await this.transformProduct(fresh!);
    return warnings.length ? { ...result, warnings } : result;
  }

  /** Changing what the public sees (going live, or altering a live product) needs product.publish. */
  private checkPublishAccess(current: string | undefined, next: string | undefined, canPublish: boolean) {
    if (canPublish) return;
    if (current === 'published' || next === 'published') {
      throw new ForbiddenException('Publishing, or changing a published product, requires the product.publish capability');
    }
  }

  private async createProductVersion(product: any, userId: string, summary?: string) {
    const last = await this.prisma.productVersion.findFirst({
      where: { product_id: product.id },
      orderBy: { version_number: 'desc' },
    });
    await this.prisma.productVersion.create({
      data: {
        product_id: product.id,
        version_number: (last?.version_number ?? 0) + 1,
        title: product.title,
        description: product.description ?? null,
        price: product.price,
        compare_at_price: product.compare_at_price ?? null,
        sku: product.sku ?? null,
        stock_quantity: product.stock_quantity ?? null,
        stock_status: product.stock_status,
        change_summary: summary ?? null,
        created_by: userId,
      },
    });
  }

  /**
   * Find all products with filtering and pagination
   */
  async findAll(
    query: QueryProductsDto,
    userId?: string,
    isAdmin = false,
    canDeleteOwn = false,
    canDeleteAny = false,
    seeOwn = false,
  ) {
    const {
      status,
      visibility,
      stock_status,
      product_type,
      tag_id,
      tag,
      tags,
      tag_logic,
      exclude_tags,
      exclude_tag_logic,
      min_price,
      max_price,
      guest_purchaseable,
      search,
      page = 1,
      limit = 20,
      sort_by = 'created_at',
      sort_order = 'desc',
      include_deleted,
    } = query;

    const skip = (page - 1) * limit;

    // Build where clause
    const where: Prisma.ProductWhereInput = {};

    if (isAdmin && include_deleted) {
      if (canDeleteAny) {
        where.deleted_at = { not: null };
      } else if (canDeleteOwn && userId) {
        where.deleted_at = { not: null };
        where.author_id = userId;
      } else {
        where.deleted_at = null;
      }
    } else {
      where.deleted_at = null;
    }

    // Status filter
    if (status) {
      where.status = status;
    }

    // Without access to drafts: published only (plus your own, if you sell).
    const deletedView = !!include_deleted && (canDeleteAny || canDeleteOwn);
    if (!isAdmin && !deletedView) {
      const published: Prisma.ProductWhereInput = {
        status: 'published',
        visibility: userId
          ? { in: [ContentVisibility.public, ContentVisibility.logged_in_only] }
          : ContentVisibility.public,
      };
      if (seeOwn && userId) {
        where.AND = [{ OR: [published, { author_id: userId }] }];
      } else {
        Object.assign(where, published);
      }
    }

    // Additional visibility filter if specified
    if (visibility && (isAdmin || seeOwn)) {
      where.visibility = visibility;
    }

    // Stock status filter
    if (stock_status) {
      where.stock_status = stock_status;
    }

    // Product type filter
    if (product_type) {
      where.product_type = product_type;
    }

    // Tag filter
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

    // Exclude tag filter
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

    // Price range filter
    if (min_price !== undefined || max_price !== undefined) {
      where.price = {};
      if (min_price !== undefined) {
        where.price.gte = min_price;
      }
      if (max_price !== undefined) {
        where.price.lte = max_price;
      }
    }

    // Guest purchaseable filter
    if (guest_purchaseable !== undefined) {
      where.guest_purchaseable = guest_purchaseable;
    }

    // Search filter
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { short_description: { contains: search, mode: 'insensitive' } },
        { sku: { contains: search, mode: 'insensitive' } },
      ];
    }

    // Execute queries
    const [products, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sort_by]: sort_order },
        include: this.getProductIncludes(),
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      data: await Promise.all(products.map((product) => this.transformProduct(product))),
      meta: {
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Find product by ID
   */
  async findById(id: string, userId?: string, isAdmin = false, seeOwn = false) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: this.getProductIncludes(),
    });

    if (!product || product.deleted_at) {
      throw new NotFoundException('Product not found');
    }

    // Check visibility permissions
    this.checkVisibilityAccess(product, userId, isAdmin || (seeOwn && product.author_id === userId));

    return this.transformProduct(product);
  }

  /**
   * Find product by slug
   */
  async findBySlug(slug: string, userId?: string, isAdmin = false, seeOwn = false) {
    const product = await this.prisma.product.findUnique({
      where: { slug },
      include: this.getProductIncludes(),
    });

    if (!product || product.deleted_at) {
      throw new NotFoundException('Product not found');
    }

    // Check visibility permissions
    this.checkVisibilityAccess(product, userId, isAdmin || (seeOwn && product.author_id === userId));

    return this.transformProduct(product);
  }

  /**
   * Update product
   */
  async update(id: string, dto: UpdateProductDto, userId: string, canEditOwn = false, canEditAny = false, canPublish = false) {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product || product.deleted_at) {
      throw new NotFoundException('Product not found');
    }

    // Check edit permissions
    const authorMatch = product.author_id === userId;
    if (!(canEditAny && product.admin_can_edit) && !(canEditOwn && authorMatch)) {
      throw new ForbiddenException('You do not have permission to edit this product');
    }
    this.checkPublishAccess(product.status, dto.status, canPublish);

    const updateWarnings: string[] = [];

    // Check slug uniqueness if changing (exclude soft-deleted and self)
    if (dto.slug && dto.slug !== product.slug) {
      const existing = await this.prisma.product.findFirst({
        where: { slug: dto.slug, deleted_at: null, NOT: { id } },
      });
      if (existing) {
        throw new ConflictException(`Product with slug "${dto.slug}" already exists`);
      }
      const deletedSlug = await this.prisma.product.findFirst({
        where: { deleted_at: { not: null }, slug: { endsWith: `__${dto.slug}` } },
      });
      if (deletedSlug) {
        updateWarnings.push(`The slug "${dto.slug}" was previously used by a deleted product. You may be recreating similar content.`);
      }
    }

    // Check SKU uniqueness if changing (exclude soft-deleted and self)
    if (dto.sku && dto.sku !== product.sku) {
      const existingSku = await this.prisma.product.findFirst({
        where: { sku: dto.sku, deleted_at: null, NOT: { id } },
      });
      if (existingSku) {
        throw new ConflictException(`Product with SKU "${dto.sku}" already exists`);
      }
      const deletedSku = await this.prisma.product.findFirst({
        where: { deleted_at: { not: null }, sku: { endsWith: `__${dto.sku}` } },
      });
      if (deletedSku) {
        updateWarnings.push(`The SKU "${dto.sku}" was previously used by a deleted product. You may be recreating similar content.`);
      }
    }

    // Digital products require at least one source file before publishing
    const effectiveType = dto.product_type ?? product.product_type;
    if (dto.status === 'published' && effectiveType === 'digital') {
      const fileCount = await this.prisma.digitalProductFile.count({
        where: { product_id: id },
      });
      if (fileCount === 0) {
        throw new UnprocessableEntityException(
          'Digital products must have at least one source file before they can be published',
        );
      }
    }

    // Handle status change to published
    let published_at = product.published_at;
    if (dto.status === 'published' && product.status !== 'published') {
      published_at = new Date();
    }

    // Prepare update data
    const updateData: Prisma.ProductUpdateInput = {
      title: dto.title,
      slug: dto.slug,
      description: dto.description,
      short_description: dto.short_description,
      price: dto.price,
      compare_at_price: dto.compare_at_price,
      sku: dto.sku,
      stock_quantity: dto.stock_quantity,
      stock_status: dto.stock_status,
      status: dto.status,
      visibility: dto.visibility,
      // Digital products are members-only (FR-021): force off whenever the effective type is digital.
      guest_purchaseable: effectiveType === 'digital' ? false : dto.guest_purchaseable,
      digital_download_cap:
        effectiveType === 'digital' ? dto.digital_download_cap : effectiveType !== product.product_type ? null : undefined,
      product_type: dto.product_type,
      author: dto.author_id !== undefined
        ? (dto.author_id ? { connect: { id: dto.author_id } } : { disconnect: true })
        : undefined,
      og_image_url: dto.og_image_url,
      meta_title: dto.meta_title,
      meta_description: dto.meta_description,
      isbn: dto.isbn,
      book_format: dto.book_format,
      page_count: dto.page_count,
      publisher: dto.publisher,
      amazon_url: dto.amazon_url,
      goodreads_url: dto.goodreads_url,
      stripe_tax_code: dto.stripe_tax_code,
      shipping_override: dto.shipping_override,
      author_can_edit: dto.author_can_edit,
      author_can_delete: dto.author_can_delete,
      admin_can_edit: dto.admin_can_edit,
      admin_can_delete: dto.admin_can_delete,
      published_at,
    };

    // Handle tag updates
    if (dto.tag_ids !== undefined) {
      await this.prisma.productTag.deleteMany({
        where: { product_id: id },
      });
      if (dto.tag_ids.length > 0) {
        updateData.tags = {
          create: dto.tag_ids.map((tagId) => ({
            tag: { connect: { id: tagId } },
          })),
        };
      }
    }

    // Update product
    const updated = await this.prisma.product.update({
      where: { id },
      data: updateData,
      include: this.getProductIncludes(),
    });

    const freshContent = dto.description ?? product.description ?? '';
    const freshExplicitIds = dto.media_ids ?? (product as any).media?.map((m: any) => m.media_id) ?? [];
    await this.mediaSync.syncEntityMedia('product', id, freshContent, freshExplicitIds);

    await this.createProductVersion(updated, userId, (dto as any).change_summary);
    const diff = diffChanges(product as any, dto as any);
    await this.auditLog.log({
      event_type: 'product.updated',
      user_id: userId,
      resource_type: 'product',
      resource_id: id,
      changes: Object.keys(diff.before).length ? diff : undefined,
    });

    if (dto.status === 'published' && product.status !== 'published') {
      this.subscriptions.notifyNewProduct(updated.id).catch((err) =>
        this.logger.error('Failed to send new product notifications', err),
      );
    }

    const updatedResult = await this.transformProduct(updated);
    return updateWarnings.length ? { ...updatedResult, warnings: updateWarnings } : updatedResult;
  }

  /**
   * Delete product (soft delete)
   */
  async remove(id: string, userId: string, canDeleteOwn = false, canDeleteAny = false) {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product || product.deleted_at) {
      throw new NotFoundException('Product not found');
    }

    // Check delete permissions
    const authorMatch = product.author_id === userId;
    if (!(canDeleteAny && product.admin_can_delete) && !(canDeleteOwn && authorMatch)) {
      throw new ForbiddenException('You do not have permission to delete this product');
    }

    // Soft delete — mangle slug and SKU so both unique slots are freed for reuse
    const ts = Date.now();
    await this.prisma.product.update({
      where: { id },
      data: {
        deleted_at: new Date(),
        slug: `__DELETED__${ts}__${product.slug}`,
        sku: product.sku ? `__DELETED__${ts}__${product.sku}` : product.sku,
      },
    });

    await this.auditLog.log({
      event_type: 'product.deleted',
      resource_type: 'product',
      resource_id: id,
      metadata: { title: product.title, slug: product.slug },
    });
  }

  /**
   * Restore a soft-deleted product (reverts to draft)
   */
  async restore(id: string, userId: string, canDeleteOwn = false, canDeleteAny = false) {
    const product = await this.prisma.product.findFirst({ where: { id, deleted_at: { not: null } } });
    if (!product) throw new NotFoundException('Deleted product not found');
    if (!canDeleteAny && !canDeleteOwn) {
      throw new ForbiddenException('You do not have permission to restore this product');
    }
    if (!canDeleteAny && canDeleteOwn && product.author_id !== userId) {
      throw new ForbiddenException('You can only restore your own products');
    }
    // Strip the __DELETED__{ts}__ prefix from slug and SKU that was applied on soft-delete
    const restoredSlug = product.slug.replace(/^__DELETED__\d+__/, '');
    const restoredSku = product.sku ? product.sku.replace(/^__DELETED__\d+__/, '') : product.sku;

    await this.prisma.product.update({
      where: { id },
      data: { deleted_at: null, status: 'draft', slug: restoredSlug, sku: restoredSku },
    });
    await this.auditLog.log({
      event_type: 'product.updated',
      user_id: userId,
      resource_type: 'product',
      resource_id: id,
      metadata: { title: product.title, action: 'restored_from_trash' },
    });
  }

  /**
   * Update stock
   */
  async getVersions(productId: string, page = 1, limit = 20) {
    const product = await this.prisma.product.findFirst({ where: { id: productId, deleted_at: null } });
    if (!product) throw new NotFoundException('Product not found');
    const skip = (page - 1) * limit;
    const [versions, total] = await Promise.all([
      this.prisma.productVersion.findMany({
        where: { product_id: productId },
        orderBy: { version_number: 'desc' },
        skip,
        take: limit,
        select: { id: true, version_number: true, title: true, price: true, stock_status: true, change_summary: true, created_by: true, created_at: true },
      }),
      this.prisma.productVersion.count({ where: { product_id: productId } }),
    ]);
    return { data: versions, meta: { total, page, limit, total_pages: Math.ceil(total / limit) } };
  }

  async getVersion(productId: string, versionNumber: number) {
    const version = await this.prisma.productVersion.findUnique({
      where: { product_id_version_number: { product_id: productId, version_number: versionNumber } },
    });
    if (!version) throw new NotFoundException('Version not found');
    return version;
  }

  async restoreVersion(productId: string, versionNumber: number, userId: string, canPublish = false) {
    const version = await this.getVersion(productId, versionNumber);
    const product = await this.prisma.product.findFirst({ where: { id: productId, deleted_at: null } });
    if (!product) throw new NotFoundException('Product not found');
    this.checkPublishAccess(product.status, undefined, canPublish);

    const restored = await this.prisma.product.update({
      where: { id: productId },
      data: {
        title: version.title,
        description: version.description ?? undefined,
        price: version.price,
        compare_at_price: version.compare_at_price ?? null,
        sku: version.sku ?? undefined,
        stock_quantity: version.stock_quantity ?? null,
        stock_status: version.stock_status as any,
      },
      include: this.getProductIncludes(),
    });

    await this.createProductVersion(restored, userId, `Restored from version ${versionNumber}`);
    await this.auditLog.log({
      event_type: 'product.updated',
      user_id: userId,
      resource_type: 'product',
      resource_id: productId,
      metadata: { restored_from_version: versionNumber },
    });

    return this.transformProduct(restored);
  }

  async updateStock(id: string, quantity: number, isAdmin = false) {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product || product.deleted_at) {
      throw new NotFoundException('Product not found');
    }

    if (!isAdmin) {
      throw new ForbiddenException('Only admins can update stock');
    }

    const newQuantity = Math.max(0, quantity);
    const stockStatus = newQuantity > 0 ? 'in_stock' : 'out_of_stock';

    return this.prisma.product.update({
      where: { id },
      data: {
        stock_quantity: newQuantity,
        stock_status: stockStatus,
      },
    });
  }

  /**
   * Generate slug from name
   */
  private static readonly SKU_STOP_WORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'of', 'for', 'in', 'to', 'with', 'by', 'at',
  ]);

  private static readonly SKU_TYPE_PREFIX: Record<string, string> = {
    physical: 'P', digital: 'D', service: 'S',
  };

  private generateSkuFromSlug(slug: string, type: string): string {
    const prefix = ProductsService.SKU_TYPE_PREFIX[type] ?? 'X';
    const parts = slug
      .toLowerCase()
      .split('-')
      .filter((p) => p.length > 0 && !ProductsService.SKU_STOP_WORDS.has(p))
      .slice(0, 3)
      .map((p) => p.slice(0, 4).toUpperCase());
    return parts.length ? `${prefix}-${parts.join('-')}` : prefix;
  }

  private async generateUniqueSku(slug: string, type: string): Promise<string> {
    const base = this.generateSkuFromSlug(slug, type);
    const taken = await this.prisma.product.findFirst({ where: { sku: base, deleted_at: null } });
    if (!taken) return base;
    for (let i = 2; i <= 99; i++) {
      const candidate = `${base}-${i}`;
      const conflict = await this.prisma.product.findFirst({ where: { sku: candidate, deleted_at: null } });
      if (!conflict) return candidate;
    }
    return `${base}-${Date.now()}`;
  }

  private generateSlug(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .substring(0, 200);
  }

  private getProductIncludes() {
    return {
      author: { select: PUBLIC_USER_SELECT },
      tags: {
        include: {
          tag: true,
        },
      },
      media: {
        include: {
          media: true,
        },
        orderBy: {
          order: 'asc' as const,
        },
      },
      _count: {
        select: {
          comments: true,
        },
      },
    };
  }

  /**
   * Check visibility access
   */
  private checkVisibilityAccess(product: any, userId?: string, isAdmin = false) {
    if (isAdmin) {
      return;
    }

    // Non-admins can't see non-published products
    if (product.status !== 'published') {
      throw new NotFoundException('Product not found');
    }

    if (product.visibility === ContentVisibility.admin_only) {
      throw new ForbiddenException('Access denied');
    }

    if (product.visibility === ContentVisibility.logged_in_only && !userId) {
      throw new ForbiddenException('Login required');
    }
  }

  /**
   * Transform product response
   */
  private async mediaUrl(filePath: string | null | undefined): Promise<string | null> {
    if (!filePath) return null;
    return this.storageProvider.getUrl(filePath);
  }

  private async buildProductBase(product: any) {
    const mediaItems = await Promise.all((product.media || []).map(async (pm: any) => ({
      id: pm.media.id,
      url: await this.mediaUrl(pm.media.file_path),
      order: pm.order,
      is_primary: pm.is_primary,
      alt_text: pm.media.alt_text ?? null,
    })));

    const primaryMedia = mediaItems.find((m: any) => m.is_primary) ?? mediaItems[0] ?? null;

    return {
      ...product,
      ...('author' in product ? { author: await toPublicUser(product.author) } : {}),
      price: parseFloat(product.price.toString()),
      tags: product.tags?.map((pt: any) => pt.tag) || [],
      media: mediaItems,
      featured_image_url: primaryMedia?.url ?? null,
      compare_at_price: product.compare_at_price ? parseFloat(product.compare_at_price.toString()) : null,
      comment_count: product._count?.comments || 0,
    };
  }

  /**
   * Fetch review_count and average_rating for a product from CommentRating.
   * review_count = approved comments with at least one rating.
   * average_rating = mean of all approved "Overall" ratings on this product.
   */
  private async getRatingStats(productId: string) {
    const [reviewCount, ratingAgg] = await Promise.all([
      this.prisma.comment.count({
        where: {
          product_id: productId,
          status: 'approved',
          deleted_at: null,
          ratings: { some: {} },
        },
      }),
      this.prisma.commentRating.aggregate({
        where: {
          title: 'Overall',
          comment: { product_id: productId, status: 'approved', deleted_at: null },
        },
        _avg: { value: true },
      }),
    ]);

    return {
      review_count: reviewCount,
      average_rating: ratingAgg._avg.value
        ? Math.round(ratingAgg._avg.value * 10) / 10
        : null,
    };
  }

  private async transformProduct(product: any) {
    const base = await this.buildProductBase(product);
    const stats = await this.getRatingStats(product.id);
    return { ...base, ...stats };
  }

  async getInventoryStats(productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { stock_quantity: true, stock_status: true, product_type: true },
    });
    if (!product) throw new NotFoundException(`Product ${productId} not found`);

    const [inCarts, purchasedNotShipped, historicalShipped] = await Promise.all([
      this.prisma.cartItem.aggregate({
        where: { product_id: productId },
        _sum: { quantity: true },
      }),
      this.prisma.orderItem.aggregate({
        where: {
          product_id: productId,
          order: { status: { in: ['processing', 'scheduled'] } },
        },
        _sum: { quantity: true },
      }),
      this.prisma.orderItem.aggregate({
        where: {
          product_id: productId,
          order: { status: { in: ['shipped', 'completed'] } },
        },
        _sum: { quantity: true },
      }),
    ]);

    return {
      product_type: product.product_type,
      stock_quantity: product.stock_quantity,
      stock_status: product.stock_status,
      units_in_carts: inCarts._sum.quantity ?? 0,
      units_purchased_not_shipped: purchasedNotShipped._sum.quantity ?? 0,
      units_available: product.stock_quantity,
      units_shipped_total: historicalShipped._sum.quantity ?? 0,
    };
  }
}
