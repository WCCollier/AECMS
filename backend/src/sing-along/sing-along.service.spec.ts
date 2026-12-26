import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { SingAlongService } from './sing-along.service';

const seed = (slug = 'silent-night') => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'prisma', 'seeds', 'sing-along', `${slug}.json`), 'utf8'));
const tag = (slug: string, name = slug) => ({ id: `t-${slug}`, slug, name });
const row = (over: any = {}) => ({ id: 's1', slug: 'a', title: 'A', status: 'published', tags: [{ tag: tag('christmas', 'Christmas') }], ...over });

function make() {
  const prisma: any = {
    singAlongSong: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(async ({ data }: any) => ({ id: 'new', ...data, tags: [] })),
      update: jest.fn(async ({ data }: any) => ({ id: 's1', slug: 'a', ...data, tags: [] })),
    },
    tag: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: any) => ({ id: `t-${data.slug}` })),
    },
    page: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
  };
  const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
  return { service: new SingAlongService(prisma, audit), prisma, audit };
}

describe('visibility gate', () => {
  const page = (over: any) => ({ id: 'p', slug: 'sing-along', title: 'S', status: 'published', visibility: 'public', parent_id: null, ...over });

  it('404s without a published backing page', async () => {
    const { service, prisma } = make();
    await expect(service.assertBackingPageAccess(null, false)).rejects.toThrow(NotFoundException);
    prisma.page.findFirst.mockResolvedValue(page({ status: 'draft' }));
    await expect(service.assertBackingPageAccess(null, true)).rejects.toThrow(NotFoundException);
  });

  it.each([
    ['public', null, false, true],
    ['logged_in_only', null, false, false],
    ['logged_in_only', { id: 'u' }, false, true],
    ['admin_only', { id: 'u' }, false, false],
    ['admin_only', { id: 'u' }, true, true],
  ])('%s / user=%j / admin=%s => allowed=%s', async (visibility, user, isAdmin, allowed) => {
    const { service, prisma } = make();
    prisma.page.findFirst.mockResolvedValue(page({ visibility }));
    const res = service.assertBackingPageAccess(user as any, isAdmin as boolean);
    if (allowed) await expect(res).resolves.toMatchObject({ cacheable: visibility === 'public' && !user });
    else await expect(res).rejects.toThrow(NotFoundException);
  });

  it('builds the nested public path', async () => {
    const { service, prisma } = make();
    prisma.page.findFirst.mockResolvedValue(page({ parent_id: 'pp' }));
    prisma.page.findUnique.mockResolvedValue({ slug: 'fun', parent_id: null });
    expect((await service.getBackingPage())!.path).toBe('/fun/sing-along');
  });
});

describe('public reads', () => {
  it('lists published, non-deleted songs in order, never selecting the blobs, with tag counts', async () => {
    const { service, prisma } = make();
    prisma.singAlongSong.findMany.mockResolvedValue([
      row({ id: '1', slug: 'x', title: 'X', tags: [{ tag: tag('christmas', 'Christmas') }, { tag: tag('folk', 'Folk') }] }),
      row({ id: '2', slug: 'y', title: 'Y' }),
    ]);
    const res = await service.listPublic();
    const args = prisma.singAlongSong.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ status: 'published', deleted_at: null });
    expect(args.orderBy).toEqual([{ display_order: 'asc' }, { title: 'asc' }]);
    expect(args.select.timing_data).toBeUndefined();
    expect(args.select.lyrics_tracks).toBeUndefined();
    expect(res.tags).toEqual([
      { id: 't-christmas', slug: 'christmas', name: 'Christmas', count: 2 },
      { id: 't-folk', slug: 'folk', name: 'Folk', count: 1 },
    ]);
    expect(res.songs[0].tags.map((t: any) => t.slug)).toEqual(['christmas', 'folk']);
  });

  it('filters by tag but keeps counts for every tag', async () => {
    const { service, prisma } = make();
    prisma.singAlongSong.findMany.mockResolvedValue([
      row({ id: '1', slug: 'x', tags: [{ tag: tag('folk', 'Folk') }] }),
      row({ id: '2', slug: 'y' }),
    ]);
    const res = await service.listPublic('Folk');
    expect(res.songs.map((s: any) => s.slug)).toEqual(['x']);
    expect(res.tags).toHaveLength(2);
  });

  it('returns the full song or 404s', async () => {
    const { service, prisma } = make();
    await expect(service.getPublic('nope')).rejects.toThrow(NotFoundException);
    prisma.singAlongSong.findFirst.mockResolvedValue(row({ timing_data: {}, lyrics_tracks: {} }));
    expect(await service.getPublic('a')).toMatchObject({ slug: 'a', timing_data: {}, lyrics_tracks: {} });
    expect(prisma.singAlongSong.findFirst.mock.calls[1][0].where).toEqual({ slug: 'a', status: 'published', deleted_at: null });
  });
});

describe('admin CRUD', () => {
  it('creates a draft by default, defaults bpm, resolves tags and audits', async () => {
    const { service, prisma, audit } = make();
    const res: any = await service.create({ ...seed(), tags: ['Christmas'], status: undefined }, 'u1');
    const data = prisma.singAlongSong.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ slug: 'silent-night', status: 'draft', tags: { create: [{ tag_id: 't-christmas' }] } });
    expect(prisma.tag.create).toHaveBeenCalledWith({ data: { name: 'Christmas', slug: 'christmas' }, select: { id: true } });
    expect(res.id).toBe('new');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'sing_along.song_created', user_id: 'u1' }));
  });

  it('rejects invalid payloads with a 400 listing the problems', async () => {
    const { service, prisma } = make();
    const bad = seed();
    delete bad.timing_data.key;
    const err: any = await service.create(bad).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify(err.getResponse())).toMatch(/timing_data\.key/);
    expect(prisma.singAlongSong.create).not.toHaveBeenCalled();
  });

  it('refuses a duplicate slug', async () => {
    const { service, prisma } = make();
    prisma.singAlongSong.findUnique.mockResolvedValue({ id: 'other', deleted_at: null });
    await expect(service.create(seed())).rejects.toThrow(ConflictException);
  });

  it('updates metadata and replaces tags', async () => {
    const { service, prisma, audit } = make();
    prisma.singAlongSong.findFirst.mockResolvedValue(row({ timing_data: seed().timing_data, lyrics_tracks: seed().lyrics_tracks }));
    await service.update('s1', { title: 'New', display_order: 3, tags: ['folk'] }, 'u1');
    const call = prisma.singAlongSong.update.mock.calls[0][0];
    expect(call.where).toEqual({ id: 's1' });
    expect(call.data).toMatchObject({ title: 'New', display_order: 3, tags: { deleteMany: {}, create: [{ tag_id: 't-folk' }] } });
    expect(call.data.status).toBeUndefined();
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'sing_along.song_updated' }));
  });

  it('finds a song by slug when the id is not a uuid, and 404s', async () => {
    const { service, prisma } = make();
    await expect(service.getAdmin('missing')).rejects.toThrow(NotFoundException);
    expect(prisma.singAlongSong.findFirst.mock.calls[0][0].where).toEqual({ deleted_at: null, slug: 'missing' });
    await service.getAdmin('3f2b8c1e-aaaa-4bbb-8ccc-123456789abc').catch(() => undefined);
    expect(prisma.singAlongSong.findFirst.mock.calls[1][0].where).toEqual({ deleted_at: null, id: '3f2b8c1e-aaaa-4bbb-8ccc-123456789abc' });
  });

  it('publishes and unpublishes with an audit trail, and rejects other statuses', async () => {
    const { service, prisma, audit } = make();
    prisma.singAlongSong.findFirst.mockResolvedValue(row({ status: 'draft' }));
    await service.setStatus('a', { status: 'published' }, 'u1');
    expect(prisma.singAlongSong.update.mock.calls[0][0].data).toEqual({ status: 'published' });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'sing_along.song_published' }));
    await service.setStatus('a', { status: 'draft' }, 'u1');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'sing_along.song_unpublished' }));
    await expect(service.setStatus('a', { status: 'archived' })).rejects.toThrow(BadRequestException);
  });

  it('soft-deletes', async () => {
    const { service, prisma, audit } = make();
    prisma.singAlongSong.findFirst.mockResolvedValue(row());
    await service.remove('a', 'u1');
    expect(prisma.singAlongSong.update.mock.calls[0][0].data.deleted_at).toBeInstanceOf(Date);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'sing_along.song_deleted' }));
  });
});

describe('agent access', () => {
  it('lists with status/tag filters and pagination, without blobs', async () => {
    const { service, prisma } = make();
    prisma.singAlongSong.count.mockResolvedValue(7);
    const res = await service.listForAgent({ status: 'draft', tag: 'Christmas', limit: 5, offset: 10 });
    const args = prisma.singAlongSong.findMany.mock.calls[0][0];
    expect(args).toMatchObject({ skip: 10, take: 5 });
    expect(args.where).toEqual({ deleted_at: null, status: 'draft', tags: { some: { tag: { slug: 'christmas' } } } });
    expect(args.select.timing_data).toBeUndefined();
    expect(res).toMatchObject({ total: 7, offset: 10, limit: 5 });
    await service.listForAgent({ status: 'all' });
    expect(prisma.singAlongSong.findMany.mock.calls[1][0].where).toEqual({ deleted_at: null });
  });

  it('requires id or slug to read', async () => {
    const { service } = make();
    await expect(service.getForAgent({})).rejects.toThrow(BadRequestException);
    await expect(service.getForAgent({ slug: 'zzz' })).rejects.toThrow(NotFoundException);
  });

  it('creates new songs as drafts, creating and linking tags, and audits', async () => {
    const { service, prisma, audit } = make();
    prisma.tag.findUnique.mockImplementation(async ({ where }: any) => (where.slug === 'christmas' ? { id: 't-christmas' } : null));
    const res = await service.upsertDraft({ ...seed(), tags: ['christmas', 'Winter Songs'] }, 'agent');
    const data = prisma.singAlongSong.create.mock.calls[0][0].data;
    expect(data.status).toBe('draft');
    expect(data.tags.create).toEqual([{ tag_id: 't-christmas' }, { tag_id: 't-winter-songs' }]);
    expect(prisma.tag.create).toHaveBeenCalledWith({ data: { name: 'Winter Songs', slug: 'winter-songs' }, select: { id: true } });
    expect(res.created).toBe(true);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ user_id: 'agent', metadata: expect.objectContaining({ via: 'mcp', status: 'draft' }) }));
  });

  it('forces an existing published song back to draft on update, never to published', async () => {
    const { service, prisma, audit } = make();
    prisma.singAlongSong.findUnique.mockResolvedValue({ id: 's1', status: 'published', deleted_at: null });
    const res = await service.upsertDraft({ ...seed(), tags: [] }, 'agent');
    expect(prisma.singAlongSong.update.mock.calls[0][0].data.status).toBe('draft');
    expect(res.created).toBe(false);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ previous_status: 'published' }) }));
  });

  it('refuses a status argument, a deleted slug, and invalid data', async () => {
    const { service, prisma } = make();
    await expect(service.upsertDraft({ ...seed(), tags: [], status: 'published' })).rejects.toThrow(BadRequestException);
    prisma.singAlongSong.findUnique.mockResolvedValue({ id: 'x', status: 'draft', deleted_at: new Date() });
    await expect(service.upsertDraft({ ...seed(), tags: [] })).rejects.toThrow(ConflictException);
    await expect(service.upsertDraft({ slug: 'x' })).rejects.toThrow(BadRequestException);
  });
});
