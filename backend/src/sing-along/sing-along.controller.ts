import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Request, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { PAGE_ACCESS } from '../capabilities/content-access';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { RequiresCapability } from '../capabilities/decorators/requires-capability.decorator';
import { PublicCache } from '../common/public-cache.interceptor';
import { SingAlongService } from './sing-along.service';

@ApiTags('sing-along')
@Controller('sing-along')
export class SingAlongController {
  constructor(
    private service: SingAlongService,
    private capabilities: CapabilitiesService,
  ) {}

  private async gate(user: any, res?: any) {
    const isAdmin = user ? await this.capabilities.canAny(user, PAGE_ACCESS) : false;
    const { cacheable } = await this.service.assertBackingPageAccess(user, isAdmin);
    // Anything that depends on who is asking must never be stored by a shared cache.
    res?.setHeader?.('Cache-Control', cacheable ? 'public, max-age=60, s-maxage=60' : 'private, no-store');
  }

  @Get('songs')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'Published songs (metadata only) and tag counts. Visible exactly as its CMS page is.' })
  async list(@Query('tag') tag?: string, @CurrentUser() user?: any, @Res({ passthrough: true }) res?: any) {
    await this.gate(user, res);
    return this.service.listPublic(tag);
  }

  @Get('songs/:slug')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'One published song with its full timing and lyrics data' })
  async one(@Param('slug') slug: string, @CurrentUser() user?: any, @Res({ passthrough: true }) res?: any) {
    await this.gate(user, res);
    return this.service.getPublic(slug);
  }
}

@ApiTags('sing-along-admin')
@ApiBearerAuth()
@Controller('admin/sing-along')
@UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
@RequiresCapability('sing_along.publish')
export class SingAlongAdminController {
  constructor(private service: SingAlongService) {}

  @Get('page-info')
  pageInfo() {
    return this.service.getBackingPage();
  }

  @Get('songs')
  list() {
    return this.service.listAdmin();
  }

  @Get('songs/:id')
  one(@Param('id') id: string) {
    return this.service.getAdmin(id);
  }

  @Post('songs')
  create(@Body() body: unknown, @Request() req: any) {
    return this.service.create(body, req.user.id);
  }

  @Patch('songs/:id/status')
  status(@Param('id') id: string, @Body() body: unknown, @Request() req: any) {
    return this.service.setStatus(id, body, req.user.id);
  }

  @Patch('songs/:id')
  update(@Param('id') id: string, @Body() body: unknown, @Request() req: any) {
    return this.service.update(id, body, req.user.id);
  }

  @Delete('songs/:id')
  remove(@Param('id') id: string, @Request() req: any) {
    return this.service.remove(id, req.user.id);
  }
}
