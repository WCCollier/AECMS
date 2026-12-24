/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- tiny HTTP harness */
import {
  CanActivate,
  ExecutionContext,
  GoneException,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DeviceLinksController } from './device-links.controller';
import { DeviceLinksService } from './device-links.service';

/** Signed in only when an x-user header is present (stand-in for the real JWT guard). */
class FakeJwt implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    if (!req.headers['x-user']) throw new UnauthorizedException();
    req.user = { id: String(req.headers['x-user']) };
    return true;
  }
}

describe('DeviceLinksController (HTTP)', () => {
  let app: INestApplication;
  const svc = { mint: jest.fn(), describe: jest.fn(), redeem: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    const mod = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }]),
      ],
      controllers: [DeviceLinksController],
      providers: [{ provide: DeviceLinksService, useValue: svc }],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(FakeJwt)
      .compile();
    app = mod.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const fid = '11111111-1111-4111-8111-111111111111';

  it('minting requires a signed-in user and passes the AUTHENTICATED user id to the service', async () => {
    await request(app.getHttpServer())
      .post(`/digital-products/library/files/${fid}/device-link`)
      .expect(401);
    expect(svc.mint).not.toHaveBeenCalled();

    svc.mint.mockResolvedValue({
      url: 'https://x/get/abc',
      expiresAt: new Date().toISOString(),
    });
    const res = await request(app.getHttpServer())
      .post(`/digital-products/library/files/${fid}/device-link`)
      .set('x-user', 'owner-1')
      .expect(201);

    // No body (older client): no reader id is passed
    expect(svc.mint).toHaveBeenCalledWith(
      'owner-1',
      fid,
      expect.any(Object),
      undefined,
    );
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('minting passes the optional reader id from the body to the service', async () => {
    svc.mint.mockResolvedValue({ url: 'https://x/get/abc', expiresAt: 'x' });
    await request(app.getHttpServer())
      .post(`/digital-products/library/files/${fid}/device-link`)
      .set('x-user', 'owner-1')
      .send({ readerId: 'kobo' })
      .expect(201);
    expect(svc.mint).toHaveBeenCalledWith(
      'owner-1',
      fid,
      expect.any(Object),
      'kobo',
    );
  });

  it('GET landing is public, read-only metadata, uncacheable, and only calls describe()', async () => {
    svc.describe.mockResolvedValue({
      productName: 'Book',
      format: 'epub',
      expiresAt: new Date().toISOString(),
    });

    const res = await request(app.getHttpServer())
      .get('/digital-products/device-links/tok123')
      .expect(200);

    expect(res.body.productName).toBe('Book');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(svc.describe).toHaveBeenCalledWith('tok123');
    expect(svc.redeem).not.toHaveBeenCalled();
  });

  it('GET landing answers 410 for a dead link', async () => {
    svc.describe.mockRejectedValue(new GoneException('gone'));
    await request(app.getHttpServer())
      .get('/digital-products/device-links/dead')
      .expect(410);
  });

  it('POST redeem streams the file as an attachment without auth', async () => {
    svc.redeem.mockResolvedValue({
      buffer: Buffer.from('EPUBDATA'),
      filename: 'My Book.epub',
      contentType: 'application/epub+zip',
    });

    const res = await request(app.getHttpServer())
      .post('/digital-products/device-links/tok123/redeem')
      .expect(200);

    expect(res.headers['content-type']).toContain('application/epub+zip');
    expect(res.headers['content-disposition']).toContain(
      "filename*=UTF-8''My%20Book.epub",
    );
    expect(res.headers['cache-control']).toBe('no-store');
    expect(svc.redeem).toHaveBeenCalledWith('tok123', expect.any(Object));
  });

  it('POST redeem on a used link is 410', async () => {
    svc.redeem.mockRejectedValue(new GoneException('used'));
    await request(app.getHttpServer())
      .post('/digital-products/device-links/tok123/redeem')
      .expect(410);
  });
});
