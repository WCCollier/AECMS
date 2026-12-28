import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Request, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { UserThrottlerGuard } from '../../common/user-throttler.guard';
import { RecommendationsService } from '../recommendations.service';
import { ImportDto, ProfileDto, SelfBooksDto, SelfNodeDto, UpdateItemDto } from './dto';
import { READING_LIST_IMPORT_PATH } from './reading-list.constants';
import { readingListError } from './reading-list.errors';
import { ReadingListGateGuard } from './reading-list.gate.guard';
import { ReadingListService } from './reading-list.service';

const MIN = 60_000;
const HOUR = 3_600_000;
const noStore = (res: any) => res?.setHeader?.('Cache-Control', 'private, no-store');

/** Customer-scoped, per-member reading list (PRD 17, 9.4). Every query is scoped to req.user.id; no endpoint takes a user id. */
@ApiTags('recommendations')
@ApiBearerAuth()
@Controller('recommendations')
@UseGuards(JwtAuthGuard, ReadingListGateGuard, UserThrottlerGuard)
export class ReadingListController {
  constructor(private list: ReadingListService, private recs: RecommendationsService) {}

  @Get('me/reading-list')
  @Throttle({ default: { limit: 60, ttl: MIN } })
  @ApiOperation({ summary: 'My reading list (also the data export)' })
  getList(@Request() req: any, @Query('include_unmatched') includeUnmatched?: string, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.getList(req.user.id, includeUnmatched === 'true');
  }

  @Get('me/reading-list/summary')
  @Throttle({ default: { limit: 60, ttl: MIN } })
  summary(@Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.getSummary(req.user.id);
  }

  @Put('me/reading-list/items/:nodeId')
  @Throttle({ default: { limit: 120, ttl: MIN } })
  putItem(@Param('nodeId') nodeId: string, @Body() dto: UpdateItemDto, @Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.putItem(req.user.id, nodeId, dto);
  }

  @Delete('me/reading-list/items/:id')
  @HttpCode(204)
  @Throttle({ default: { limit: 120, ttl: MIN } })
  async deleteItem(@Param('id') id: string, @Request() req: any) {
    await this.list.deleteItem(req.user.id, id);
  }

  // The route-scoped 1 MB JSON parser in main.ts (configureBodyParsers) is mounted on this same path.
  @Post(READING_LIST_IMPORT_PATH.replace('/recommendations/', ''))
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: HOUR } })
  import(@Body() dto: ImportDto, @Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.importItems(req.user.id, dto);
  }

  @Put('me/reading-list/profile')
  @Throttle({ default: { limit: 10, ttl: HOUR } })
  profile(@Body() dto: ProfileDto, @Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.setProfile(req.user.id, dto.keep_unmatched);
  }

  /** "This is me": link (or, with `node_id: null`, unlink) the member's own reviewer/author node. Private; grants nothing. */
  @Put('me/reading-list/self-node')
  @Throttle({ default: { limit: 30, ttl: MIN } })
  setSelfNode(@Body() dto: SelfNodeDto, @Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.setSelfNode(req.user.id, dto.node_id);
  }

  @Post('me/reading-list/self-node/mark-read')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: MIN } })
  markSelfBooksRead(@Body() dto: SelfBooksDto, @Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.markSelfBooksRead(req.user.id, dto.node_ids);
  }

  @Post('me/reading-list/self-node/dismiss')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: MIN } })
  dismissSelfBooks(@Body() dto: SelfBooksDto, @Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.dismissSelfBooks(req.user.id, dto.node_ids);
  }

  @Delete('me/reading-list')
  @Throttle({ default: { limit: 5, ttl: HOUR } })
  purge(@Query('confirm') confirm: string | undefined, @Request() req: any, @Res({ passthrough: true }) res?: any) {
    noStore(res);
    return this.list.purge(req.user.id, confirm === 'true');
  }

  @Get('match-index')
  @Throttle({ default: { limit: 60, ttl: MIN } })
  @ApiOperation({ summary: 'Match index of active books for browser-side matching (signed in, private, ETag)' })
  async matchIndex(@Request() req: any, @Res({ passthrough: true }) res: any) {
    const mi = await this.recs.getMatchIndex();
    if (!mi) throw readingListError(404, 'reading_list_disabled', 'Not found');
    if ('notReady' in mi) throw readingListError(503, 'graph_not_ready', 'The graph is not ready yet. Try again later.');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('ETag', `"${mi.etag}"`);
    const inm = String(req.headers?.['if-none-match'] ?? '');
    if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '').replace(/"/g, '') === mi.etag)) {
      res.status(304);
      return;
    }
    return mi.body;
  }
}
