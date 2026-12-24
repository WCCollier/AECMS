/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- tiny HTTP harness */
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  GoneException,
  INestApplication,
  Injectable,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { CAPABILITIES_KEY } from '../capabilities/decorators/requires-capability.decorator';
import { DeviceLinkVerificationController } from './device-link-verification.controller';
import { DeviceLinkVerificationService } from './device-link-verification.service';

/** Signed in only when an x-user header is present (stand-in for the real JWT guard). */
class FakeJwt implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    if (!req.headers['x-user']) throw new UnauthorizedException();
    req.user = { id: String(req.headers['x-user']) };
    return true;
  }
}
class FakeBackstage implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    if (ctx.switchToHttp().getRequest().headers['x-session'] !== 'backstage')
      throw new ForbiddenException('Backstage session required');
    return true;
  }
}
/** Reads the REAL @RequiresCapability metadata and checks it against an x-caps header. */
@Injectable()
class FakeCapability implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(ctx: ExecutionContext) {
    const needed = this.reflector.getAllAndOverride<string[]>(
      CAPABILITIES_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    const has = String(
      ctx.switchToHttp().getRequest().headers['x-caps'] ?? '',
    ).split(',');
    if (!needed?.some((c) => has.includes(c))) throw new ForbiddenException();
    return true;
  }
}

describe('DeviceLinkVerificationController (HTTP)', () => {
  let app: INestApplication;
  const svc = {
    getPublicStatus: jest.fn(),
    adminOverview: jest.fn(),
    reset: jest.fn(),
    listPrompts: jest.fn(),
    answerInApp: jest.fn(),
    describeByToken: jest.fn(),
    answerByToken: jest.fn(),
  };
  const id = '11111111-1111-4111-8111-111111111111';
  const admin = (r: request.Test) =>
    r
      .set('x-user', 'a1')
      .set('x-session', 'backstage')
      .set('x-caps', 'digital.deliver');

  beforeEach(async () => {
    jest.resetAllMocks();
    const mod = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }]),
      ],
      controllers: [DeviceLinkVerificationController],
      providers: [{ provide: DeviceLinkVerificationService, useValue: svc }],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(FakeJwt)
      .overrideGuard(BackstageGuard)
      .useClass(FakeBackstage)
      .overrideGuard(CapabilityGuard)
      .useClass(FakeCapability)
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });
  afterEach(async () => {
    await app.close();
  });

  it('public status is open and returns only { methods: { id: boolean } }', async () => {
    svc.getPublicStatus.mockResolvedValue({ kobo: true, boox: false });
    const res = await request(app.getHttpServer())
      .get('/digital-products/device-link-methods')
      .expect(200);
    expect(res.body).toEqual({ methods: { kobo: true, boox: false } });
  });

  describe('admin endpoints', () => {
    it('overview needs a signed-in backstage session with digital.deliver', async () => {
      svc.adminOverview.mockResolvedValue({ methods: [], history: [] });
      const url = '/digital-products/device-link-methods/admin';
      await request(app.getHttpServer()).get(url).expect(401);
      await request(app.getHttpServer())
        .get(url)
        .set('x-user', 'm1')
        .set('x-session', 'customer')
        .expect(403);
      await request(app.getHttpServer())
        .get(url)
        .set('x-user', 'm1')
        .set('x-session', 'backstage')
        .expect(403); // no capability
      await admin(request(app.getHttpServer()).get(url)).expect(200);
      expect(svc.adminOverview).toHaveBeenCalledTimes(1);
    });

    it('a non-admin (anonymous, member, backstage without the capability) cannot reset', async () => {
      const url = '/digital-products/device-link-methods/kobo/reset';
      await request(app.getHttpServer()).post(url).expect(401);
      await request(app.getHttpServer())
        .post(url)
        .set('x-user', 'm1')
        .expect(403);
      await request(app.getHttpServer())
        .post(url)
        .set('x-user', 'm1')
        .set('x-session', 'backstage')
        .set('x-caps', 'product.edit')
        .expect(403);
      expect(svc.reset).not.toHaveBeenCalled();
    });

    it('an admin reset passes the AUTHENTICATED admin id', async () => {
      svc.getPublicStatus.mockResolvedValue({ kobo: false });
      await admin(
        request(app.getHttpServer()).post(
          '/digital-products/device-link-methods/kobo/reset',
        ),
      ).expect(200);
      expect(svc.reset).toHaveBeenCalledWith('kobo', 'a1');
    });
  });

  describe('member prompts', () => {
    it('require sign-in and use the authenticated user id', async () => {
      svc.listPrompts.mockResolvedValue([]);
      await request(app.getHttpServer())
        .get('/digital-products/library/device-link-prompts')
        .expect(401);
      await request(app.getHttpServer())
        .get('/digital-products/library/device-link-prompts')
        .set('x-user', 'm1')
        .expect(200);
      expect(svc.listPrompts).toHaveBeenCalledWith('m1');

      const url = `/digital-products/library/device-link-prompts/${id}/answer`;
      await request(app.getHttpServer())
        .post(url)
        .send({ answer: 'yes' })
        .expect(401);
      await request(app.getHttpServer())
        .post(url)
        .set('x-user', 'm1')
        .send({ answer: 'maybe' })
        .expect(400);
      await request(app.getHttpServer())
        .post('/digital-products/library/device-link-prompts/not-a-uuid/answer')
        .set('x-user', 'm1')
        .send({ answer: 'yes' })
        .expect(400);
      expect(svc.answerInApp).not.toHaveBeenCalled();
      await request(app.getHttpServer())
        .post(url)
        .set('x-user', 'm1')
        .send({ answer: 'no' })
        .expect(200);
      expect(svc.answerInApp).toHaveBeenCalledWith('m1', id, 'no');
    });
  });

  describe('emailed link', () => {
    it('GET only describes — it never records an answer — and is uncacheable', async () => {
      svc.describeByToken.mockResolvedValue({
        productName: 'Book',
        format: 'epub',
        readerLabel: 'Kobo',
        expiresAt: 'x',
      });
      const res = await request(app.getHttpServer())
        .get('/digital-products/device-link-confirmations/tok')
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(svc.describeByToken).toHaveBeenCalledWith('tok');
      expect(svc.answerByToken).not.toHaveBeenCalled();
      expect(svc.answerInApp).not.toHaveBeenCalled();
    });

    it('POST records the answer; a GET with ?answer=yes still does not', async () => {
      svc.describeByToken.mockResolvedValue({});
      await request(app.getHttpServer())
        .get('/digital-products/device-link-confirmations/tok?answer=yes')
        .expect(200);
      expect(svc.answerByToken).not.toHaveBeenCalled();

      await request(app.getHttpServer())
        .post('/digital-products/device-link-confirmations/tok/answer')
        .send({ answer: 'bogus' })
        .expect(400);
      await request(app.getHttpServer())
        .post('/digital-products/device-link-confirmations/tok/answer')
        .send({ answer: 'yes' })
        .expect(200);
      expect(svc.answerByToken).toHaveBeenCalledWith('tok', 'yes');
    });

    it('a dead token answers 410', async () => {
      svc.describeByToken.mockRejectedValue(new GoneException('gone'));
      svc.answerByToken.mockRejectedValue(new GoneException('gone'));
      await request(app.getHttpServer())
        .get('/digital-products/device-link-confirmations/x')
        .expect(410);
      await request(app.getHttpServer())
        .post('/digital-products/device-link-confirmations/x/answer')
        .send({ answer: 'no' })
        .expect(410);
    });
  });
});
