import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Request, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { PAGE_ACCESS } from '../capabilities/content-access';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { CaptchaService } from '../auth/captcha.service';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { RequiresCapability } from '../capabilities/decorators/requires-capability.decorator';
import { PublicCache } from '../common/public-cache.interceptor';
import { RecommendationsService } from './recommendations.service';
import { CreateSuggestionDto, UpdateSuggestionDto } from './dto';

@ApiTags('recommendations')
@Controller('recommendations')
export class RecommendationsController {
  constructor(
    private service: RecommendationsService,
    private captcha: CaptchaService,
    private capabilities: CapabilitiesService,
  ) {}

  private async gate(user: any) {
    const isAdmin = user ? await this.capabilities.canAny(user, PAGE_ACCESS) : false;
    return this.service.assertBackingPageAccess(user, isAdmin);
  }

  // ── Public ────────────────────────────────────────────────────────────────

  @Get('graph')
  @UseGuards(OptionalJwtAuthGuard)
  @PublicCache(60)
  @ApiOperation({ summary: 'The published recommendations graph (published: false when none yet). Visible exactly as its CMS page is.' })
  async graph(@CurrentUser() user?: any, @Res({ passthrough: true }) res?: any) {
    const { cacheable } = await this.gate(user);
    // Anything that depends on who is asking must never be stored by a shared cache.
    res?.setHeader?.('Cache-Control', cacheable ? 'public, max-age=60, s-maxage=60' : 'private, no-store');
    return this.service.getPublicGraph();
  }

  @Post('suggestions')
  @UseGuards(OptionalJwtAuthGuard)
  @HttpCode(201)
  @ApiOperation({ summary: 'Suggest a recommendation pointer: book, author, recommended-by, reference link (CAPTCHA, rate limited)' })
  async suggest(@Body() dto: CreateSuggestionDto, @Request() req: any) {
    await this.gate(req.user);
    if (dto.website?.trim() || dto.company?.trim()) return { ok: true }; // honeypot: look successful, store nothing
    const ipHash = RecommendationsService.hashIp(RecommendationsService.clientIp(req));
    this.service.enforceRateLimit(ipHash);
    await this.captcha.verifyRequired(dto.captchaToken);
    await this.service.createSuggestion(dto, ipHash);
    return { ok: true };
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

  @Get('admin/page-info')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'The CMS page that mounts the recommendations module (route, status, visibility)' })
  pageInfo() {
    return this.service.getBackingPage();
  }

  @Get('admin/datasets')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  list() {
    return this.service.listDatasets();
  }

  @Post('admin/datasets')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  upload(@Body() body: unknown, @Request() req: any) {
    return this.service.createDraft(body, req.user.id);
  }

  @Post('admin/datasets/:id/publish')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  publish(@Param('id') id: string, @Request() req: any) {
    return this.service.publish(id, req.user.id);
  }

  @Delete('admin/datasets/:id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  remove(@Param('id') id: string, @Request() req: any) {
    return this.service.deleteDraft(id, req.user.id);
  }

  @Get('admin/suggestions')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  suggestions(@Query('status') status?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    return this.service.listSuggestions({ status, page: page ? Number(page) : undefined, limit: limit ? Number(limit) : undefined });
  }

  @Get('admin/suggestions/export.csv')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  async exportCsv(@Res() res: any) {
    const csv = await this.service.exportSuggestionsCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="recommendation-suggestions.csv"');
    res.send(csv);
  }

  @Patch('admin/suggestions/:id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  updateSuggestion(@Param('id') id: string, @Body() dto: UpdateSuggestionDto, @Request() req: any) {
    return this.service.updateSuggestion(id, dto, req.user.id);
  }
}
