/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- tiny HTTP harness */
import {
  Controller,
  INestApplication,
  Post,
  UseGuards,
  CanActivate,
  ExecutionContext,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import {
  UserThrottlerGuard,
  KINDLE_SEND_LIMIT_PER_MINUTE,
} from './user-throttler.guard';

/** Stand-in for JwtAuthGuard: the user id comes from a test header. */
class FakeAuth implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    req.user = { id: String(req.headers['x-user']) };
    return true;
  }
}

@Controller('t')
@UseGuards(FakeAuth)
class TestController {
  @Post('send')
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: { limit: KINDLE_SEND_LIMIT_PER_MINUTE, ttl: 60_000 } })
  send() {
    return { ok: true };
  }
}

describe('UserThrottlerGuard on /kindle/send-style routes', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const mod = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }]),
      ],
      controllers: [TestController],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (user: string) =>
    request(app.getHttpServer()).post('/t/send').set('x-user', user);

  it('allows 5 sends a minute per user and returns 429 on the 6th', async () => {
    for (let i = 0; i < 5; i++) await post('u1').expect(201);
    await post('u1').expect(429);
  });

  it('counts per user, not globally: another user is unaffected', async () => {
    for (let i = 0; i < 5; i++) await post('u1').expect(201);
    await post('u1').expect(429);
    await post('u2').expect(201);
  });
});
