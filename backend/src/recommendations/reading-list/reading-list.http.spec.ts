import { INestApplication, NotFoundException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { configureBodyParsers } from '../../body-parsers';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CapabilitiesService } from '../../capabilities/capabilities.service';
import { RecommendationsService } from '../recommendations.service';
import { ReadingListController } from './reading-list.controller';
import { ReadingListGateGuard } from './reading-list.gate.guard';
import { ReadingListService } from './reading-list.service';
import { READING_LIST_IMPORT_PATH } from './reading-list.constants';

/** HTTP-level behaviour of the reading-list routes with the service mocked: gate, throttles, DTO caps, ownership scoping. */
describe('reading-list HTTP surface', () => {
  let app: INestApplication;
  let mode = 'on';
  let pageVisible = true;
  const list: any = {
    getList: jest.fn().mockResolvedValue({ items: [] }),
    getSummary: jest.fn().mockResolvedValue({ enabled: true, total: 0 }),
    putItem: jest.fn().mockResolvedValue({ item: {}, resolved_node_id: 'n' }),
    deleteItem: jest.fn().mockResolvedValue(undefined),
    importItems: jest.fn().mockResolvedValue({ results: [], totals: {} }),
    setProfile: jest.fn().mockResolvedValue({ profile: {}, deleted_unmatched: 0 }),
    purge: jest.fn().mockResolvedValue({ deleted_items: 0 }),
    setSelfNode: jest.fn().mockResolvedValue({ self_node: null, unmarked_self_books: [] }),
    markSelfBooksRead: jest.fn().mockResolvedValue({ created: 0 }),
    dismissSelfBooks: jest.fn().mockResolvedValue({ self_node: null, unmarked_self_books: [] }),
  };
  const recs: any = {
    getReadingListMode: jest.fn(async () => mode),
    assertBackingPageAccess: jest.fn(async () => {
      if (!pageVisible) throw new NotFoundException('Not found');
      return { page: {}, cacheable: true };
    }),
    getMatchIndex: jest.fn(async () => ({ etag: 'abc123', body: { etag: 'abc123', wave: 1, books: [] } })),
  };
  const caps: any = { canAny: jest.fn().mockResolvedValue(false) };

  // A fake session: x-user = "<id>:<role>"; no header means signed out.
  const fakeJwt = {
    canActivate: (ctx: any) => {
      const req = ctx.switchToHttp().getRequest();
      const h = req.headers['x-user'];
      if (!h) return false;
      const [id, role] = String(h).split(':');
      req.user = { id, role, session_type: 'customer' };
      return true;
    },
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }])],
      controllers: [ReadingListController],
      providers: [
        { provide: ReadingListService, useValue: list },
        { provide: RecommendationsService, useValue: recs },
        { provide: CapabilitiesService, useValue: caps },
        ReadingListGateGuard,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(fakeJwt)
      .compile();
    app = mod.createNestApplication({ bodyParser: false });
    configureBodyParsers(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    mode = 'on';
    pageVisible = true;
    jest.clearAllMocks();
  });

  const as = (id: string, role = 'member') => ({ 'x-user': `${id}:${role}` });
  const http = () => request(app.getHttpServer());

  describe('kill switch (D1)', () => {
    const routes: [string, string][] = [
      ['get', '/recommendations/me/reading-list'],
      ['get', '/recommendations/me/reading-list/summary'],
      ['put', '/recommendations/me/reading-list/items/abc'],
      ['delete', '/recommendations/me/reading-list/items/abc'],
      ['post', READING_LIST_IMPORT_PATH],
      ['put', '/recommendations/me/reading-list/profile'],
      ['delete', '/recommendations/me/reading-list?confirm=true'],
      ['get', '/recommendations/match-index'],
      ['put', '/recommendations/me/reading-list/self-node'],
      ['post', '/recommendations/me/reading-list/self-node/mark-read'],
      ['post', '/recommendations/me/reading-list/self-node/dismiss'],
    ];
    it.each(routes)('off: %s %s is a 404 reading_list_disabled', async (m, url) => {
      mode = 'off';
      const res = await (http() as any)[m](url).set(as('u1', 'owner')).send({});
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('reading_list_disabled');
    });
    it.each(routes)('owner: %s %s is a 404 for a member', async (m, url) => {
      mode = 'owner';
      const res = await (http() as any)[m](url).set(as('u1', 'member')).send({});
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('reading_list_disabled');
    });
    it('owner: the owner role is allowed', async () => {
      mode = 'owner';
      expect((await http().get('/recommendations/me/reading-list/summary').set(as('o1', 'owner'))).status).toBe(200);
    });
    it('on: any signed-in member is allowed; signed out is 403/401, never data', async () => {
      expect((await http().get('/recommendations/me/reading-list/summary').set(as('u1'))).status).toBe(200);
      const anon = await http().get('/recommendations/me/reading-list/summary');
      expect([401, 403]).toContain(anon.status);
      expect(list.getSummary).toHaveBeenCalledTimes(1);
    });
    it('a hidden or unpublished backing page is the same 404', async () => {
      pageVisible = false;
      const res = await http().get('/recommendations/me/reading-list/summary').set(as('u1'));
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('reading_list_disabled');
    });
  });

  describe('self node ("This is me") routes', () => {
    const URL = '/recommendations/me/reading-list/self-node';
    const NODE = '00000000-0000-4000-8000-000000000009';
    it('link, switch and unlink go to the service scoped to the session user, private and uncached', async () => {
      const res = await http().put(URL).set(as('alice')).send({ node_id: NODE, user_id: 'victim' });
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(list.setSelfNode).toHaveBeenCalledWith('alice', NODE);
      await http().put(URL).set(as('alice')).send({ node_id: null });
      expect(list.setSelfNode).toHaveBeenLastCalledWith('alice', null);
    });
    it('rejects a missing, empty or non-uuid node_id (400) without calling the service', async () => {
      for (const body of [{}, { node_id: '' }, { node_id: 'not-a-uuid' }, { node_id: 5 }]) expect((await http().put(URL).set(as('alice')).send(body)).status).toBe(400);
      expect(list.setSelfNode).not.toHaveBeenCalled();
    });
    it('mark-read and dismiss take an optional list of uuids, scoped to the session user', async () => {
      const m = await http().post(`${URL}/mark-read`).set(as('alice')).send({ node_ids: [NODE] });
      expect(m.status).toBe(200);
      expect(m.headers['cache-control']).toBe('private, no-store');
      expect(list.markSelfBooksRead).toHaveBeenCalledWith('alice', [NODE]);
      await http().post(`${URL}/dismiss`).set(as('alice')).send({});
      expect(list.dismissSelfBooks).toHaveBeenCalledWith('alice', undefined);
      expect((await http().post(`${URL}/mark-read`).set(as('alice')).send({ node_ids: ['nope'] })).status).toBe(400);
      expect(list.markSelfBooksRead).toHaveBeenCalledTimes(1);
    });
    it('signed out is never served', async () => {
      expect([401, 403]).toContain((await http().put(URL).send({ node_id: null })).status);
    });
  });

  describe('ownership scoping (IDOR)', () => {
    it('every call is scoped to the session user and no endpoint takes a user id', async () => {
      await http().get('/recommendations/me/reading-list?user_id=victim').set(as('alice'));
      await http().put('/recommendations/me/reading-list/items/node-1').set(as('alice')).send({ rating: 4, user_id: 'victim' });
      await http().delete('/recommendations/me/reading-list/items/item-of-bob').set(as('alice'));
      expect(list.getList.mock.calls[0][0]).toBe('alice');
      expect(list.putItem.mock.calls[0][0]).toBe('alice');
      expect(list.putItem.mock.calls[0][2]).toEqual({ rating: 4 }); // user_id stripped by the whitelist
      expect(list.deleteItem).toHaveBeenCalledWith('alice', 'item-of-bob');
    });
  });

  describe('throttling and caps', () => {
    it('the 11th import in an hour returns 429', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) statuses.push((await http().post(READING_LIST_IMPORT_PATH).set(as('throttled')).send({ items: [] })).status);
      expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
      expect(statuses[10]).toBe(429);
      // another user is unaffected (per-user tracker)
      expect((await http().post(READING_LIST_IMPORT_PATH).set(as('other')).send({ items: [] })).status).toBe(200);
    });
    it('the 6th purge in an hour returns 429', async () => {
      const s: number[] = [];
      for (let i = 0; i < 6; i++) s.push((await http().delete('/recommendations/me/reading-list?confirm=true').set(as('purger'))).status);
      expect(s[5]).toBe(429);
    });
    it('an import with 501 items is a 400; 500 is accepted', async () => {
      const item = { match_state: 'unmatched', source: 'goodreads', source_key: 'gr:1', title: 't' };
      expect((await http().post(READING_LIST_IMPORT_PATH).set(as('caps')).send({ items: Array(501).fill(item) })).status).toBe(400);
      expect((await http().post(READING_LIST_IMPORT_PATH).set(as('caps2')).send({ items: Array(500).fill(item) })).status).toBe(200);
    });
    it('DTO rejects bad enums, ratings and dates', async () => {
      const bad = [
        { match_state: 'weird', source: 'goodreads' },
        { match_state: 'matched', source: 'nope', node_id: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f' },
        { match_state: 'matched', source: 'goodreads', node_id: 'not-a-uuid' },
        { match_state: 'matched', source: 'goodreads', node_id: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', rating: 6 },
        { match_state: 'matched', source: 'goodreads', node_id: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', read_at: '14/05/2023' },
      ];
      for (const b of bad) expect((await http().post(READING_LIST_IMPORT_PATH).set(as('dto')).send({ items: [b] })).status).toBe(400);
    });
    it('the delete-all route requires confirm=true at the service', async () => {
      await http().delete('/recommendations/me/reading-list').set(as('c1'));
      expect(list.purge).toHaveBeenCalledWith('c1', false);
    });
  });

  describe('match-index (D5)', () => {
    it('is private, ETag-ed and answers 304 to a matching If-None-Match', async () => {
      const ok = await http().get('/recommendations/match-index').set(as('m1'));
      expect(ok.status).toBe(200);
      expect(ok.headers['cache-control']).toBe('private, no-cache');
      expect(ok.headers['etag']).toBe('"abc123"');
      const cached = await http().get('/recommendations/match-index').set(as('m1')).set('If-None-Match', '"abc123"');
      expect(cached.status).toBe(304);
      expect(cached.text).toBe('');
      const stale = await http().get('/recommendations/match-index').set(as('m1')).set('If-None-Match', '"old"');
      expect(stale.status).toBe(200);
    });
    it('answers 503 while the tables are not populated', async () => {
      recs.getMatchIndex.mockResolvedValueOnce({ notReady: true });
      expect((await http().get('/recommendations/match-index').set(as('m1'))).status).toBe(503);
    });
  });

  describe('responses are private', () => {
    it('list and summary are private, no-store', async () => {
      expect((await http().get('/recommendations/me/reading-list').set(as('p1'))).headers['cache-control']).toBe('private, no-store');
      expect((await http().get('/recommendations/me/reading-list/summary').set(as('p1'))).headers['cache-control']).toBe('private, no-store');
    });
  });
});
