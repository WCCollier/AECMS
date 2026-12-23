import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Res,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { MAX_DIGITAL_FILE_BYTES } from './digital-products.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { RequiresCapability } from '../capabilities/decorators/requires-capability.decorator';
import { DigitalProductsService } from './digital-products.service';
import { DownloadLogService, RequestContext } from './download-log.service';
import {
  CreateDigitalFileDto,
  UpdateDigitalFileDto,
  TestPersonalizationDto,
} from './dto/digital-product.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

/** Client IP + user agent for the download log (IP is hashed before it is stored). */
export function requestContext(req: Request): RequestContext {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  const ua = req.headers['user-agent'];
  return { ip: first || req.ip, userAgent: Array.isArray(ua) ? ua[0] : ua };
}

/** RFC 6266 header with an ASCII fallback plus the UTF-8 name, so titles with spaces/accents save correctly. */
export function attachmentHeader(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

@Controller('digital-products')
export class DigitalProductsController {
  constructor(
    private readonly digitalProductsService: DigitalProductsService,
    private readonly downloadLog: DownloadLogService,
  ) {}

  // ==========================================================================
  // MEMBER LIBRARY (FR-021) — permanent entitlements, authenticated only
  // ==========================================================================

  /**
   * The signed-in member's library: every title they own with its downloadable formats.
   * No counters and no expiry — access is permanent.
   */
  @Get('library')
  @UseGuards(JwtAuthGuard)
  async getLibrary(@CurrentUser() user: any) {
    return this.digitalProductsService.getLibrary(user.id);
  }

  /**
   * Download one file from the library. Authenticated request (no URL/token involved):
   * entitlement → per-title cap → daily rate limit → personalised with the ACCOUNT's name → logged.
   */
  @Get('library/files/:fileId/download')
  @UseGuards(JwtAuthGuard)
  async downloadLibraryFile(
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @CurrentUser() user: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { buffer, filename, contentType } = await this.digitalProductsService.downloadForMember(
      user.id,
      fileId,
      requestContext(req),
    );

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', attachmentHeader(filename));
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  // ==========================================================================
  // BACKSTAGE
  // ==========================================================================

  /**
   * Staff report of unusual download activity (rate-limit refusals, high volume, many IPs).
   */
  @Get('anomalies')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('digital.deliver')
  async getAnomalies() {
    return { data: await this.downloadLog.anomalies() };
  }

  /**
   * List all digital files across all products — for the backstage Digital Storage panel
   */
  @Get('files/all')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('digital.deliver')
  async listAllFiles(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
  ) {
    return this.digitalProductsService.listAllFiles(
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 50,
      search,
    );
  }

  /**
   * Upload a digital file for a product (Admin only)
   */
  @Post('files')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DIGITAL_FILE_BYTES } }))
  async uploadFile(
    @Body() dto: CreateDigitalFileDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      return { error: 'No file uploaded' };
    }

    return this.digitalProductsService.uploadDigitalFile(
      dto,
      file.buffer,
      file.originalname,
    );
  }

  /**
   * Get all digital files for a product
   */
  @Get('products/:productId/files')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  async getProductFiles(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.digitalProductsService.getProductFiles(productId);
  }

  /**
   * Get a specific digital file
   */
  @Get('files/:id')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  async getDigitalFile(@Param('id', ParseUUIDPipe) id: string) {
    return this.digitalProductsService.getDigitalFile(id);
  }

  /**
   * Update digital file settings
   */
  @Put('files/:id')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  async updateDigitalFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDigitalFileDto,
  ) {
    return this.digitalProductsService.updateDigitalFile(id, dto);
  }

  /**
   * Delete a digital file
   */
  @Delete('files/:id')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.delete')
  async deleteDigitalFile(@Param('id', ParseUUIDPipe) id: string) {
    await this.digitalProductsService.deleteDigitalFile(id);
    return { message: 'Digital file deleted successfully' };
  }

  /**
   * Test personalization — generates a sample personalized file (Admin only)
   */
  @Post('files/test-personalization')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  async testPersonalization(
    @Body() dto: TestPersonalizationDto,
    @Res() res: Response,
  ) {
    const { buffer, filename, contentType } =
      await this.digitalProductsService.testPersonalization(dto);

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', attachmentHeader(filename));
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  }
}
