import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { DeviceLinksService } from './device-links.service';
import {
  attachmentHeader,
  requestContext,
} from './digital-products.controller';
import { UserThrottlerGuard } from './user-throttler.guard';
import { MintDeviceLinkDto } from './dto/device-link.dto';

/**
 * FR-021 Option C — device links.
 *
 *  POST library/files/:fileId/device-link   signed-in owner mints a link (shown once)
 *  GET  device-links/:token                 PUBLIC, read-only landing metadata (never consumes)
 *  POST device-links/:token/redeem          PUBLIC, the only step that releases the file
 *
 * The token is the credential for the two public routes; they are throttled per IP.
 */
@Controller('digital-products')
export class DeviceLinksController {
  constructor(private readonly deviceLinks: DeviceLinksService) {}

  @Post('library/files/:fileId/device-link')
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async mint(
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @CurrentUser() user: { id: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body?: MintDeviceLinkDto,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.deviceLinks.mint(
      user.id,
      fileId,
      requestContext(req),
      body?.readerId,
    );
  }

  @Get('device-links/:token')
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async describe(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return this.deviceLinks.describe(token);
  }

  @Post('device-links/:token/redeem')
  @HttpCode(200)
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async redeem(
    @Param('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { buffer, filename, contentType } = await this.deviceLinks.redeem(
      token,
      requestContext(req),
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', attachmentHeader(filename));
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.send(buffer);
  }
}
