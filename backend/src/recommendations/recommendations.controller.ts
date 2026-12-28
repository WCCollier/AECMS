import { Body, Controller, Optional, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Request, Res, UseGuards } from '@nestjs/common';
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
import { GraphAdminService } from './graph-admin.service';
import { CreateSuggestionDto, FlagsDto, IdentifierDto, MergeNodeDto, UpdateSuggestionDto } from './dto';

@ApiTags('recommendations')
@Controller('recommendations')
export class RecommendationsController {
  constructor(
    private service: RecommendationsService,
    private captcha: CaptchaService,
    private capabilities: CapabilitiesService,
    @Optional() private graphAdmin?: GraphAdminService,
  ) {}

  private get tools(): GraphAdminService {
    return this.graphAdmin!;
  }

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
    const envelope = await this.service.getPublicGraph();
    // PR 1: the same value for every caller (a rendering hint; servers enforce the key on every endpoint).
    return { ...envelope, features: { reading_list: await this.service.getReadingListMode() } };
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
  @ApiOperation({ summary: 'Upload a dataset draft. Body: the dataset itself, or { dataset, label?, summary?, base_revision?, base_dataset_id?, supersedes_draft_id?, client_run_id? }' })
  upload(@Body() body: any, @Request() req: any) {
    // Backward compatible: a bare dataset still works; the envelope form carries the optional versioning metadata.
    const envelope = body && typeof body === 'object' && 'dataset' in body && !('nodes' in body);
    if (!envelope) return this.service.createDraft(body, req.user.id);
    const { dataset, label, summary, base_revision, base_dataset_id, supersedes_draft_id, client_run_id } = body;
    return this.service.createDraft(dataset, req.user.id, { label, summary, base_revision, base_dataset_id, supersedes_draft_id, client_run_id });
  }

  @Post('admin/datasets/:id/publish')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  publish(@Param('id') id: string, @Request() req: any) {
    return this.service.publish(id, req.user.id);
  }

  @Post('admin/datasets/:id/restore')
  @HttpCode(201)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Restore an ARCHIVED dataset: creates a NEW draft copy (with lineage) based on the current live graph. Never re-publishes the archived row. Idempotent per source.' })
  restore(@Param('id') id: string, @Request() req: any) {
    return this.service.restoreDataset(id, req.user.id);
  }

  // ── Relational graph tools (Phase 32 PR 0) ──────────────────────────────

  @Get('admin/datasets/:id/plan')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Fresh dry-run apply plan for a dataset against the current graph tables' })
  plan(@Param('id') id: string) {
    return this.tools.plan(id);
  }

  @Post('admin/datasets/:id/resolve')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Save the operator decisions (import_plan) for a dataset; returns the new plan' })
  resolve(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.tools.resolve(id, body, req.user.id);
  }

  @Post('admin/datasets/:id/rehearse')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Rolled-back strict apply of a draft: proves the apply works without changing anything live' })
  rehearse(@Param('id') id: string, @Request() req: any) {
    return this.tools.rehearse(id, req.user.id);
  }

  @Post('admin/datasets/:id/reapply')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Retry the table apply of the published dataset' })
  reapply(@Param('id') id: string, @Request() req: any) {
    return this.tools.reapply(id, req.user.id);
  }

  @Get('admin/graph/export')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'The live graph as a v1 dataset including uid and identifiers' })
  exportGraph() {
    return this.tools.exportGraph();
  }

  @Get('admin/graph/status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Live graph revision, published dataset, counts, graph source and the open drafts' })
  graphStatus() {
    return this.tools.getStatus();
  }

  @Post('admin/graph/backfill')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Backfill the graph tables from the published dataset (dry run unless apply=true)' })
  backfill(@Query('apply') apply: string | undefined, @Request() req: any) {
    return this.tools.backfill(apply === 'true', req.user.id);
  }

  @Get('admin/graph/verify')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Read-only verification of the graph tables against the published dataset' })
  verify() {
    return this.tools.verify();
  }

  @Get('admin/nodes')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  nodes(
    @Query('status') status?: string,
    @Query('kind') kind?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string,
  ) {
    return this.tools.listNodes({ status, kind, q, page: page ? Number(page) : undefined, page_size: pageSize ? Number(pageSize) : undefined });
  }

  @Get('admin/nodes/:id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  node(@Param('id') id: string) {
    return this.tools.getNode(id);
  }

  @Get('admin/nodes/:id/identifiers')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  identifiers(@Param('id') id: string) {
    return this.tools.listIdentifiers(id);
  }

  @Put('admin/nodes/:id/identifiers')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  addIdentifier(@Param('id') id: string, @Body() dto: IdentifierDto, @Request() req: any) {
    return this.tools.addIdentifier(id, dto, req.user.id);
  }

  @Delete('admin/nodes/:id/identifiers/:identifierId')
  @HttpCode(204)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  async removeIdentifier(@Param('id') id: string, @Param('identifierId') identifierId: string, @Request() req: any) {
    await this.tools.removeIdentifier(id, identifierId, req?.user?.id);
  }

  @Patch('admin/nodes/:id/fields')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Edit curated node fields (url, public_note, tone, cautions, hop, publisher, genre, indie_status). Needs expected_version (edit_version) for optimistic concurrency; records per-field provenance.' })
  editFields(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.tools.editNodeFields(id, body ?? {}, req.user.id);
  }

  @Post('admin/nodes/:id/merge')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Merge a duplicate node (loser_id) into this one. Cannot be undone in v1.' })
  merge(@Param('id') id: string, @Body() dto: MergeNodeDto, @Request() req: any) {
    return this.tools.merge(id, dto, req.user.id);
  }

  @Get('admin/flags')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  getFlags() {
    return this.tools.getFlags();
  }

  @Put('admin/flags')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('recommendations.publish')
  @ApiOperation({ summary: 'Set the graph source (dataset | tables). tables is refused until the cutover gate passes.' })
  setFlags(@Body() dto: FlagsDto, @Request() req: any) {
    return this.tools.setFlags(dto, req.user.id);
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
