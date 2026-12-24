import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { RequiresCapability } from '../capabilities/decorators/requires-capability.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { DeviceLinkVerificationService } from './device-link-verification.service';
import { ConfirmationAnswerDto } from './dto/device-link.dto';
import { UserThrottlerGuard } from './user-throttler.guard';

/**
 * FR-021 — device-link verification.
 *
 *  GET  device-link-methods                              PUBLIC  { methods: { [readerId]: boolean } } only
 *  GET  library/device-link-prompts                      member  open "did it arrive?" prompts
 *  POST library/device-link-prompts/:id/answer           member  answer one prompt (own, once)
 *  GET  device-link-confirmations/:token                 PUBLIC  read-only landing data (records nothing)
 *  POST device-link-confirmations/:token/answer          PUBLIC  token is the credential; records the answer
 *  GET  device-link-methods/admin                        digital.deliver  status + yes/no history
 *  POST device-link-methods/:readerId/reset              digital.deliver  un-verify a method
 */
@Controller('digital-products')
export class DeviceLinkVerificationController {
  constructor(private readonly verification: DeviceLinkVerificationService) {}

  @Get('device-link-methods')
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async publicStatus() {
    return { methods: await this.verification.getPublicStatus() };
  }

  // Declared BEFORE the ':readerId' routes so "admin" is never read as a reader id.
  @Get('device-link-methods/admin')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('digital.deliver')
  async adminOverview() {
    return this.verification.adminOverview();
  }

  @Post('device-link-methods/:readerId/reset')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('digital.deliver')
  async reset(
    @Param('readerId') readerId: string,
    @CurrentUser() user: { id: string },
  ) {
    await this.verification.reset(readerId, user.id);
    return { methods: await this.verification.getPublicStatus() };
  }

  @Get('library/device-link-prompts')
  @UseGuards(JwtAuthGuard)
  async prompts(@CurrentUser() user: { id: string }) {
    return { data: await this.verification.listPrompts(user.id) };
  }

  @Post('library/device-link-prompts/:id/answer')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async answerPrompt(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ConfirmationAnswerDto,
    @CurrentUser() user: { id: string },
  ) {
    await this.verification.answerInApp(user.id, id, body.answer);
    return { ok: true };
  }

  @Get('device-link-confirmations/:token')
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async describe(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return this.verification.describeByToken(token);
  }

  @Post('device-link-confirmations/:token/answer')
  @HttpCode(200)
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async answerByToken(
    @Param('token') token: string,
    @Body() body: ConfirmationAnswerDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    await this.verification.answerByToken(token, body.answer);
    return { ok: true };
  }
}
