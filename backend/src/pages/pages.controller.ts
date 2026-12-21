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
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { PagesService } from './pages.service';
import { CreatePageDto, UpdatePageDto, QueryPagesDto, ReorderPagesDto } from './dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { RequiresCapability } from '../capabilities/decorators/requires-capability.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

import { CapabilitiesService } from '../capabilities/capabilities.service';
import { PAGE_ACCESS } from '../capabilities/content-access';
import { PublicCache } from '../common/public-cache.interceptor';

@ApiTags('pages')
@Controller('pages')
export class PagesController {
  constructor(
    private readonly pagesService: PagesService,
    private readonly capabilitiesService: CapabilitiesService,
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('page.create')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a new page' })
  async create(@Body() dto: CreatePageDto, @CurrentUser() user: any) {
    const canPublish = await this.capabilitiesService.can(user, 'page.publish');
    return this.pagesService.create(dto, user.id, canPublish);
  }

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Get all pages with filtering and pagination' })
  async findAll(@Query() query: QueryPagesDto, @CurrentUser() user: any) {
    const isAdmin = await this.capabilitiesService.canAny(user, PAGE_ACCESS);
    return this.pagesService.findAll(query, user?.id, isAdmin);
  }

  @Get('hierarchy')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Get page hierarchy tree' })
  async getHierarchy(@CurrentUser() user: any) {
    const isAdmin = await this.capabilitiesService.canAny(user, PAGE_ACCESS);
    return this.pagesService.getHierarchy(user?.id, isAdmin);
  }

  @Get('nav')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Get published nav items as a tree (for the site header)' })
  getNavItems(@CurrentUser() user: any) {
    return this.pagesService.getNavItems(user?.id);
  }

  @Get('by-path')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Resolve a URL path to a page (e.g., /author/bio)' })
  async findByPath(@Query('path') path: string, @CurrentUser() user: any) {
    const isAdmin = await this.capabilitiesService.canAny(user, PAGE_ACCESS);
    const segments = (path || '').replace(/^\//, '').split('/').filter(Boolean);
    return this.pagesService.findByPath(segments, user?.id, isAdmin);
  }

  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Get page by ID' })
  async findById(@Param('id') id: string, @CurrentUser() user: any) {
    const isAdmin = await this.capabilitiesService.canAny(user, PAGE_ACCESS);
    return this.pagesService.findById(id, user?.id, isAdmin);
  }

  @Get('slug/:slug')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Get page by slug' })
  async findBySlug(@Param('slug') slug: string, @CurrentUser() user: any) {
    const isAdmin = await this.capabilitiesService.canAny(user, PAGE_ACCESS);
    return this.pagesService.findBySlug(slug, user?.id, isAdmin);
  }

  @Patch('reorder')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('page.edit')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Batch-update nav_order for a sibling group' })
  reorder(@Body() dto: ReorderPagesDto) {
    return this.pagesService.reorder(dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('page.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a page' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdatePageDto,
    @CurrentUser() user: any,
  ) {
    const isAdmin = user?.session_type === 'backstage';
    const canPublish = await this.capabilitiesService.can(user, 'page.publish');
    return this.pagesService.update(id, dto, user.id, isAdmin, canPublish);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('page.delete')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a page' })
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    const isAdmin = user?.session_type === 'backstage';
    return this.pagesService.remove(id, user.id, isAdmin);
  }

  @Get(':id/versions')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('page.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List page versions' })
  getVersions(
    @Param('id') id: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.pagesService.getVersions(id, page, limit);
  }

  @Get(':id/versions/:vnum')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('page.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a specific page version' })
  getPageVersion(@Param('id') id: string, @Param('vnum') vnum: string) {
    return this.pagesService.getPageVersion(id, parseInt(vnum, 10));
  }

  @Post(':id/versions/:vnum/restore')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('page.edit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Restore page to a previous version (creates new draft)' })
  async restorePageVersion(
    @Param('id') id: string,
    @Param('vnum') vnum: string,
    @CurrentUser() user: any,
  ) {
    const canPublish = await this.capabilitiesService.can(user, 'page.publish');
    return this.pagesService.restorePageVersion(id, parseInt(vnum, 10), user.id, canPublish);
  }
}
