import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';

import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { ProductsService } from './products.service';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { CreateProductDto, UpdateProductDto, QueryProductsDto } from './dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { RequiresCapability } from '../capabilities/decorators/requires-capability.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

import { PRODUCT_ACCESS } from '../capabilities/content-access';
import { PublicCache } from '../common/public-cache.interceptor';

@ApiTags('products')
@Controller('products')
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly capabilitiesService: CapabilitiesService,
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.create')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a new product' })
  async create(@Body() dto: CreateProductDto, @CurrentUser() user: any) {
    const [canPublish, canEditAny] = await Promise.all([
      this.capabilitiesService.can(user, 'product.publish'),
      this.capabilitiesService.can(user, 'product.edit'),
    ]);
    return this.productsService.create(dto, canPublish, user.id, canEditAny);
  }

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Get all products with filtering and pagination' })
  @ApiQuery({ name: 'tag', required: false, type: String, description: 'Filter by tag slug' })
  @ApiQuery({ name: 'tags', required: false, type: String, description: 'Filter by multiple tag slugs (comma-separated)' })
  @ApiQuery({ name: 'tag_logic', required: false, enum: ['and', 'or'], description: 'Multi-tag logic (default: and)' })
  async findAll(@Query() query: QueryProductsDto, @CurrentUser() user: any) {
    const isBackstage = user?.session_type === 'backstage';
    const [seeAll, seeOwn] = await Promise.all([
      this.capabilitiesService.canAny(user, PRODUCT_ACCESS.all),
      this.capabilitiesService.canAny(user, PRODUCT_ACCESS.own),
    ]);

    let canDeleteOwn = false;
    let canDeleteAny = false;
    if (isBackstage && query.include_deleted && user?.id) {
      [canDeleteAny, canDeleteOwn] = await Promise.all([
        this.capabilitiesService.can(user, 'product.delete'),
        this.capabilitiesService.can(user, 'product.delete.own'),
      ]);
    }
    return this.productsService.findAll(query, user?.id, seeAll, canDeleteOwn, canDeleteAny, seeOwn);
  }

  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get product by ID' })
  async findById(@Param('id') id: string, @CurrentUser() user: any) {
    const [seeAll, seeOwn] = await Promise.all([
      this.capabilitiesService.canAny(user, PRODUCT_ACCESS.all),
      this.capabilitiesService.canAny(user, PRODUCT_ACCESS.own),
    ]);
    return this.productsService.findById(id, user?.id, seeAll, seeOwn);
  }

  @Get('slug/:slug')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Get product by slug' })
  async findBySlug(@Param('slug') slug: string, @CurrentUser() user: any) {
    const [seeAll, seeOwn] = await Promise.all([
      this.capabilitiesService.canAny(user, PRODUCT_ACCESS.all),
      this.capabilitiesService.canAny(user, PRODUCT_ACCESS.own),
    ]);
    return this.productsService.findBySlug(slug, user?.id, seeAll, seeOwn);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, BackstageGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a product' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
    @CurrentUser() user: any,
  ) {
    const [canEditAny, canEditOwn, canPublish] = await Promise.all([
      this.capabilitiesService.can(user, 'product.edit'),
      this.capabilitiesService.can(user, 'product.edit.own'),
      this.capabilitiesService.can(user, 'product.publish'),
    ]);
    return this.productsService.update(id, dto, user.id, canEditOwn, canEditAny, canPublish);
  }

  @Patch(':id/stock')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update product stock' })
  updateStock(
    @Param('id') id: string,
    @Body('quantity') quantity: number,
    @CurrentUser() user: any,
  ) {
    return this.productsService.updateStock(id, quantity, user?.session_type === 'backstage');
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, BackstageGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a product' })
  async remove(@Param('id') id: string, @CurrentUser() user: any) {
    const [canDeleteAny, canDeleteOwn] = await Promise.all([
      this.capabilitiesService.can(user, 'product.delete'),
      this.capabilitiesService.can(user, 'product.delete.own'),
    ]);
    return this.productsService.remove(id, user.id, canDeleteOwn, canDeleteAny);
  }

  @Post(':id/restore')
  @UseGuards(JwtAuthGuard, BackstageGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restore a soft-deleted product (reverts to draft)' })
  async restore(@Param('id') id: string, @CurrentUser() user: any) {
    const [canDeleteAny, canDeleteOwn] = await Promise.all([
      this.capabilitiesService.can(user, 'product.delete'),
      this.capabilitiesService.can(user, 'product.delete.own'),
    ]);
    return this.productsService.restore(id, user.id, canDeleteOwn, canDeleteAny);
  }

  @Get(':id/versions')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List product versions' })
  getVersions(
    @Param('id') id: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.productsService.getVersions(id, page, limit);
  }

  @Get(':id/versions/:vnum')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a specific product version' })
  getVersion(@Param('id') id: string, @Param('vnum') vnum: string) {
    return this.productsService.getVersion(id, parseInt(vnum, 10));
  }

  @Post(':id/versions/:vnum/restore')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Restore product to a previous version' })
  async restoreVersion(
    @Param('id') id: string,
    @Param('vnum') vnum: string,
    @CurrentUser() user: any,
  ) {
    const canPublish = await this.capabilitiesService.can(user, 'product.publish');
    return this.productsService.restoreVersion(id, parseInt(vnum, 10), user.id, canPublish);
  }

  @Get(':id/inventory-stats')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('product.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get inventory statistics for a product (admin)' })
  getInventoryStats(@Param('id') id: string) {
    return this.productsService.getInventoryStats(id);
  }
}
