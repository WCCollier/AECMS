import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Inject,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionService } from '../encryption/encryption.service';
import type { StorageProvider } from '../storage';
import { STORAGE_PROVIDER } from '../storage';
import { PersonalizationService } from './personalization.service';
import { EntitlementsService } from './entitlements.service';
import {
  DownloadLogService,
  DeliveryChannel,
  RequestContext,
} from './download-log.service';
import {
  CreateDigitalFileDto,
  UpdateDigitalFileDto,
  DigitalFileResponseDto,
  PersonalizationOptionsDto,
  FileFormat,
  TestPersonalizationDto,
} from './dto/digital-product.dto';

/** Largest source file accepted (FR-021): keeps e-reader email attachments deliverable. */
export const MAX_DIGITAL_FILE_BYTES = 16 * 1024 * 1024;

export interface MemberFile {
  buffer: Buffer;
  filename: string;
  contentType: string;
}

@Injectable()
export class DigitalProductsService {
  private readonly logger = new Logger(DigitalProductsService.name);

  constructor(
    private prisma: PrismaService,
    @Inject(STORAGE_PROVIDER)
    private storageProvider: StorageProvider,
    private personalizationService: PersonalizationService,
    private encryption: EncryptionService,
    private entitlements: EntitlementsService,
    private downloadLog: DownloadLogService,
  ) {}

  /**
   * Upload a digital file for a product
   */
  async uploadDigitalFile(
    dto: CreateDigitalFileDto,
    fileBuffer: Buffer,
    originalFilename: string,
  ): Promise<DigitalFileResponseDto> {
    if (fileBuffer.length > MAX_DIGITAL_FILE_BYTES) {
      throw new BadRequestException(
        `File is too large (max ${MAX_DIGITAL_FILE_BYTES / 1024 / 1024} MB)`,
      );
    }
    // Verify product exists and is digital
    const product = await this.prisma.product.findUnique({
      where: { id: dto.productId },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    if (product.product_type !== 'digital') {
      throw new BadRequestException('Product must be a digital product');
    }

    // Check if file for this format already exists (upsert: replace if so)
    const existing = await this.prisma.digitalProductFile.findUnique({
      where: {
        product_id_format: {
          product_id: dto.productId,
          format: dto.format,
        },
      },
    });

    // Validate file format
    const extension = originalFilename.toLowerCase().split('.').pop();
    if (extension !== dto.format) {
      throw new BadRequestException(
        `File extension does not match format. Expected .${dto.format}`,
      );
    }

    // Store the file
    const storagePath = `digital-products/${dto.productId}/${dto.format}/${Date.now()}-${originalFilename}`;
    await this.storageProvider.upload(fileBuffer, storagePath, {
      contentType: this.getContentType(dto.format),
      metadata: {
        productId: dto.productId,
        format: dto.format,
        originalFilename,
      },
    });

    // Upsert database record — replace existing slot if present.
    // (max_downloads is retired: downloads from the member library are unlimited. The column
    // keeps its DB default and is no longer read or written.)
    const digitalFile = existing
      ? await this.prisma.digitalProductFile.update({
          where: { id: existing.id },
          data: {
            file_id: storagePath,
            personalization_enabled: dto.personalizationEnabled ?? existing.personalization_enabled,
            personalization_tested: false,
          },
        })
      : await this.prisma.digitalProductFile.create({
          data: {
            product_id: dto.productId,
            format: dto.format,
            file_id: storagePath,
            personalization_enabled: dto.personalizationEnabled ?? false,
          },
        });

    this.logger.log(
      `Uploaded ${dto.format} file for product ${dto.productId}`,
    );

    return this.mapToFileResponse(digitalFile);
  }

  /**
   * Get all digital files for a product
   */
  async getProductFiles(productId: string): Promise<DigitalFileResponseDto[]> {
    const files = await this.prisma.digitalProductFile.findMany({
      where: { product_id: productId },
      orderBy: { format: 'asc' },
    });

    return files.map((f) => this.mapToFileResponse(f));
  }

  /**
   * List all digital files across all products — for the backstage Digital Storage panel
   */
  async listAllFiles(page = 1, limit = 50, search?: string) {
    const skip = (page - 1) * limit;
    const where = search
      ? { product: { title: { contains: search, mode: 'insensitive' as const } } }
      : {};

    const [files, total] = await Promise.all([
      this.prisma.digitalProductFile.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        include: {
          product: { select: { id: true, title: true, slug: true, status: true } },
        },
      }),
      this.prisma.digitalProductFile.count({ where }),
    ]);

    return {
      data: files.map((f) => ({
        id: f.id,
        product_id: f.product_id,
        product: f.product,
        format: f.format,
        file_path: f.file_id,
        personalization_enabled: f.personalization_enabled,
        personalization_tested: f.personalization_tested,
        created_at: f.created_at,
        updated_at: f.updated_at,
      })),
      meta: { total, page, limit, total_pages: Math.ceil(total / limit) },
    };
  }

  /**
   * Get a specific digital file
   */
  async getDigitalFile(id: string): Promise<DigitalFileResponseDto> {
    const file = await this.prisma.digitalProductFile.findUnique({
      where: { id },
    });

    if (!file) {
      throw new NotFoundException('Digital file not found');
    }

    return this.mapToFileResponse(file);
  }

  /**
   * Update digital file settings
   */
  async updateDigitalFile(
    id: string,
    dto: UpdateDigitalFileDto,
  ): Promise<DigitalFileResponseDto> {
    const file = await this.prisma.digitalProductFile.findUnique({
      where: { id },
    });

    if (!file) {
      throw new NotFoundException('Digital file not found');
    }

    const updated = await this.prisma.digitalProductFile.update({
      where: { id },
      data: {
        personalization_enabled: dto.personalizationEnabled,
      },
    });

    return this.mapToFileResponse(updated);
  }

  /**
   * Delete a digital file
   */
  async deleteDigitalFile(id: string): Promise<void> {
    const file = await this.prisma.digitalProductFile.findUnique({
      where: { id },
    });

    if (!file) {
      throw new NotFoundException('Digital file not found');
    }

    // Delete from storage
    try {
      await this.storageProvider.delete(file.file_id);
    } catch (error) {
      this.logger.error(`Failed to delete file from storage: ${error}`);
    }

    // Delete database record
    await this.prisma.digitalProductFile.delete({
      where: { id },
    });

    this.logger.log(`Deleted digital file ${id}`);
  }

  // ==========================================================================
  // MEMBER LIBRARY (FR-021) — permanent entitlements, unlimited downloads
  // ==========================================================================

  /** The signed-in member's library (titles + their files). */
  async getLibrary(userId: string) {
    return this.entitlements.listLibrary(userId);
  }

  /**
   * Gate a delivery of one file to a member, on any channel:
   * entitled (not revoked) → per-title cap → daily rate limit. Refusals are logged.
   * Returns the resolved file/product/entitlement; the caller delivers and then calls
   * `downloadLog.record(..., true, ...)` (or a failure row) with the same target.
   */
  async gateDelivery(
    userId: string,
    fileId: string,
    channel: DeliveryChannel,
    ctx: RequestContext = {},
  ) {
    const { file, product, entitlement } = await this.entitlements.authorizeFile(userId, fileId);
    const target = {
      userId,
      productId: product.id,
      productCap: product.digital_download_cap ?? null,
      fileId: file.id,
      format: file.format as string,
      channel,
    };
    if (!entitlement) {
      await this.downloadLog.record(target, false, 'not_entitled', ctx);
      throw new ForbiddenException('You do not have access to this title');
    }
    await this.downloadLog.enforce(target, ctx);
    return { file, product, entitlement, target };
  }

  /**
   * Build the file a member receives: fetch from storage and, when enabled, stamp it with the
   * name of the AUTHENTICATED ACCOUNT (never a request parameter). One builder for every channel
   * (download, Kindle, device link) so the personalisation is identical.
   */
  async buildMemberFile(
    userId: string,
    file: { id: string; file_id: string; format: string; personalization_enabled: boolean; product: { title: string } },
    entitlement: { order_id: string | null; granted_at: Date },
  ): Promise<MemberFile> {
    let buffer = await this.storageProvider.download(file.file_id);
    const format = file.format as FileFormat;

    if (file.personalization_enabled) {
      const customerName = await this.resolveAccountName(userId);
      const order = entitlement.order_id
        ? await this.prisma.order.findUnique({
            where: { id: entitlement.order_id },
            select: { order_number: true },
          })
        : null;
      const options: PersonalizationOptionsDto = {
        customerName: customerName || undefined,
        orderNumber: order?.order_number,
        purchaseDate: entitlement.granted_at.toLocaleDateString(),
      };
      buffer = await this.personalizationService.personalize(buffer, format, options);
    }

    return {
      buffer,
      filename: `${file.product.title}.${file.format}`,
      contentType: this.getContentType(format),
    };
  }

  /** Name printed in a personalised copy: the account's first/last name, else the account email. */
  async resolveAccountName(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return '';
    const fn = await this.encryption.decrypt(user.first_name_enc);
    const ln = await this.encryption.decrypt(user.last_name_enc);
    return `${fn || ''} ${ln || ''}`.trim() || user.email;
  }

  /**
   * In-app download: gate → build → log success. Unlimited in count; protected by entitlement,
   * the per-title daily rate limit, the optional cap and the log.
   */
  async downloadForMember(
    userId: string,
    fileId: string,
    ctx: RequestContext = {},
  ): Promise<MemberFile> {
    const { file, entitlement, target } = await this.gateDelivery(userId, fileId, 'download', ctx);
    let built: MemberFile;
    try {
      built = await this.buildMemberFile(userId, { ...file, product: { title: file.product.title } }, entitlement);
    } catch (err: any) {
      await this.downloadLog.record(target, false, 'delivery_failed', ctx);
      throw err;
    }
    await this.downloadLog.record(target, true, null, ctx);
    this.logger.log(`Library download: ${built.filename} (user ${userId})`);
    return built;
  }

  /**
   * Test personalization — generate a sample personalized file using dummy data.
   * Admin only — used to verify personalization before publishing.
   */
  async testPersonalization(
    dto: TestPersonalizationDto,
  ): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
    let file: any;

    if (dto.fileId) {
      file = await this.prisma.digitalProductFile.findUnique({
        where: { id: dto.fileId },
        include: { product: true },
      });
    } else if (dto.productId && dto.format) {
      file = await this.prisma.digitalProductFile.findUnique({
        where: {
          product_id_format: {
            product_id: dto.productId,
            format: dto.format,
          },
        },
        include: { product: true },
      });
    }

    if (!file) {
      throw new NotFoundException('Digital file not found');
    }

    const fileBuffer = await this.storageProvider.download(file.file_id);
    const dummyOptions: PersonalizationOptionsDto = {
      customerName: 'Test Customer',
      orderNumber: 'TEST-00000',
      purchaseDate: new Date().toLocaleDateString(),
    };

    const personalizedBuffer = await this.personalizationService.personalize(
      fileBuffer,
      file.format as FileFormat,
      dummyOptions,
    );

    // Mark as tested
    await this.prisma.digitalProductFile.update({
      where: { id: file.id },
      data: { personalization_tested: true },
    });

    const productName = file.product?.title || 'document';
    const filename = `TEST-${productName}.${file.format}`;
    const contentType = this.getContentType(file.format as FileFormat);

    this.logger.log(`Test personalization generated for file ${file.id}`);

    return { buffer: personalizedBuffer, filename, contentType };
  }

  getContentType(format: FileFormat): string {
    switch (format) {
      case FileFormat.EPUB:
        return 'application/epub+zip';
      case FileFormat.PDF:
        return 'application/pdf';
      default:
        return 'application/octet-stream';
    }
  }

  private mapToFileResponse(file: any): DigitalFileResponseDto {
    return {
      id: file.id,
      productId: file.product_id,
      format: file.format,
      fileId: file.file_id,
      personalizationEnabled: file.personalization_enabled,
      personalizationTested: file.personalization_tested ?? false,
      createdAt: file.created_at,
      updatedAt: file.updated_at,
    };
  }
}
