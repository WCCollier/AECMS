import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Request, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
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
  ) {}

  // ── Public ────────────────────────────────────────────────────────────────

  @Get('graph')
  @PublicCache(60)
  @ApiOperation({ summary: 'The published recommendations graph (published: false when none yet)' })
  graph() {
    return this.service.getPublicGraph();
  }

  @Post('suggestions')
  @HttpCode(201)
  @ApiOperation({ summary: 'Suggest a correction or addition (CAPTCHA, rate limited)' })
  async suggest(@Body() dto: CreateSuggestionDto, @Request() req: any) {
    if (dto.website?.trim() || dto.company?.trim()) return { ok: true }; // honeypot: look successful, store nothing
    const ipHash = RecommendationsService.hashIp(RecommendationsService.clientIp(req));
    this.service.enforceRateLimit(ipHash);
    await this.captcha.verifyRequired(dto.captchaToken);
    await this.service.createSuggestion(dto, ipHash);
    return { ok: true };
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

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
    return this.service.updateSuggestion(id, dto.status, req.user.id);
  }
}
