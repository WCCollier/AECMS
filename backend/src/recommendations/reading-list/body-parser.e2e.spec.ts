import { Body, Controller, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { configureBodyParsers } from '../../body-parsers';
import { READING_LIST_IMPORT_PATH } from './reading-list.constants';

/** R16: pins body-parser 2.2.2's skip behaviour against the SAME parser setup main.ts uses. No database needed. */
@Controller()
class ImportEcho {
  @Post(READING_LIST_IMPORT_PATH.slice(1))
  imp(@Body() body: any) {
    return { n: Array.isArray(body?.items) ? body.items.length : -1, first: body?.items?.[0]?.v ?? null };
  }
  @Post('other')
  other(@Body() body: any) {
    return { n: Array.isArray(body?.items) ? body.items.length : -1 };
  }
}

describe('reading-list import body parsing (configureBodyParsers)', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [ImportEcho] }).compile();
    app = mod.createNestApplication({ bodyParser: false });
    configureBodyParsers(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });
  afterAll(async () => app?.close());

  const bodyOf = (items: number, pad: number) => JSON.stringify({ items: Array.from({ length: items }, (_, i) => ({ v: i === 0 ? 'first' : 'x'.repeat(pad) })) });

  it('a valid ~600 KB body is parsed exactly once and reaches the handler intact (the later global parser leaves it alone)', async () => {
    const payload = bodyOf(600, 1000); // about 612 KB
    expect(payload.length).toBeGreaterThan(600_000);
    expect(payload.length).toBeLessThan(1_048_576);
    const res = await request(app.getHttpServer()).post(READING_LIST_IMPORT_PATH).set('Content-Type', 'application/json').send(payload);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ n: 600, first: 'first' });
  });

  it('a body of exactly 1 MB + 1 byte is rejected with 413 before the router', async () => {
    const overhead = Buffer.byteLength(JSON.stringify({ items: [{ v: '' }] }));
    const payload = JSON.stringify({ items: [{ v: 'x'.repeat(1_048_577 - overhead) }] });
    expect(Buffer.byteLength(payload)).toBe(1_048_577);
    const res = await request(app.getHttpServer()).post(READING_LIST_IMPORT_PATH).set('Content-Type', 'application/json').send(payload);
    expect(res.status).toBe(413);
  });

  it('the scoped limit does not leak: another route still accepts a body over 1 MB (global 10 MB parser)', async () => {
    const payload = JSON.stringify({ items: [{ v: 'x'.repeat(1_200_000) }] });
    const res = await request(app.getHttpServer()).post('/other').set('Content-Type', 'application/json').send(payload);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ n: 1 });
  });

  it('malformed JSON on the import route is a 400 from the parser', async () => {
    const res = await request(app.getHttpServer()).post(READING_LIST_IMPORT_PATH).set('Content-Type', 'application/json').send('{"items": [');
    expect(res.status).toBe(400);
  });
});
