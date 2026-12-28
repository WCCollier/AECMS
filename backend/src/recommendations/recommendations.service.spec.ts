import { BadRequestException, ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { RATE_LIMIT_MAX, RecommendationsService, csvField } from './recommendations.service';
import { validDataset } from './fixtures';
import { parseDataset } from './dataset.schema';

function make(published: any = null) {
  const prisma: any = {
    recommendationDataset: {
      create: jest.fn(async ({ data }: any) => ({ id: 'd1', ...data })),
      // the published row for the published / wave lookups; no draft twin unless a test says so
      findFirst: jest.fn(async ({ where }: any = {}) => (where?.status === 'draft' ? null : published)),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    recommendationSuggestion: {
      create: jest.fn(async ({ data }: any) => ({ id: 's1', ...data })),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn(async ({ data }: any) => ({ id: 's1', ...data })),
      count: jest.fn().mockResolvedValue(0),
    },
    page: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
    capability: { findUnique: jest.fn().mockResolvedValue({ id: 'c' }) },
    roleCapability: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([{ email: 'o@x.test' }]) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(async (arg: any) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg))),
  };
  const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
  const email: any = { send: jest.fn().mockResolvedValue({ success: true }) };
  return { service: new RecommendationsService(prisma, audit, email), prisma, audit, email };
}

const publishedRow = () => ({ id: 'p1', wave: 1, status: 'published', payload: (parseDataset(validDataset()) as any).data, stats: {}, published_at: new Date(), generated_at: new Date() });

describe('RecommendationsService', () => {
  it('reports an empty state when nothing is published', async () => {
    expect(await make().service.getPublicGraph()).toEqual({ published: false, dataset: null });
  });

  it('returns the published dataset', async () => {
    const res: any = await make(publishedRow()).service.getPublicGraph();
    expect(res.published).toBe(true);
    expect(res.dataset.id).toBe('p1');
  });

  it('stores a valid draft, audits it and diffs against the published one', async () => {
    const { service, prisma, audit } = make(publishedRow());
    const res = await service.createDraft(validDataset(), 'u1');
    expect(prisma.recommendationDataset.create.mock.calls[0][0].data).toMatchObject({ status: 'draft', wave: 2, created_by: 'u1' });
    expect(res).toMatchObject({ id: 'd1', status: 'draft', stats: { nodes: 3 }, diff_vs_published: { node_delta: 0 } });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.dataset_submitted' }));
  });

  it('refuses an invalid draft', async () => {
    const { service, prisma } = make();
    await expect(service.createDraft({ nope: true })).rejects.toThrow(BadRequestException);
    expect(prisma.recommendationDataset.create).not.toHaveBeenCalled();
  });

  it('publishes atomically, archives the old one and audits', async () => {
    const { service, prisma, audit } = make();
    prisma.recommendationDataset.findUnique.mockResolvedValue({ id: 'd1', status: 'draft', wave: 2 });
    await service.publish('d1', 'u1');
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.recommendationDataset.updateMany).toHaveBeenCalledWith({ where: { status: 'published' }, data: { status: 'archived' } });
    expect(prisma.recommendationDataset.update.mock.calls[0][0].data).toMatchObject({ status: 'published', published_by: 'u1' });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.dataset_published' }));
  });

  it('publish and delete handle missing and wrong-status rows', async () => {
    const { service, prisma } = make();
    prisma.recommendationDataset.findUnique.mockResolvedValue(null);
    await expect(service.publish('x', 'u')).rejects.toThrow(NotFoundException);
    await expect(service.deleteDraft('x')).rejects.toThrow(NotFoundException);
    prisma.recommendationDataset.findUnique.mockResolvedValue({ id: 'p', status: 'published' });
    // only a draft can be published: published, archived and superseded rows are 409s with a stable code
    for (const [status, code] of [['published', 'already_published'], ['archived', 'archived_not_publishable'], ['superseded', 'draft_superseded']]) {
      prisma.recommendationDataset.findUnique.mockResolvedValue({ id: 'p', status });
      await expect(service.publish('p', 'u')).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code }) });
    }
    expect(prisma.recommendationDataset.update).not.toHaveBeenCalled();
    prisma.recommendationDataset.findUnique.mockResolvedValue({ id: 'p', status: 'published' });
    await expect(service.deleteDraft('p')).rejects.toThrow('Only drafts');
    prisma.recommendationDataset.findUnique.mockResolvedValue({ id: 'd', status: 'draft' });
    await service.deleteDraft('d');
    expect(prisma.recommendationDataset.delete).toHaveBeenCalledWith({ where: { id: 'd' } });
  });

  it('lists datasets with a diff for drafts only', async () => {
    const { service, prisma } = make();
    const pub = publishedRow();
    const draft = { ...publishedRow(), id: 'd1', status: 'draft', created_at: new Date() };
    prisma.recommendationDataset.findMany.mockResolvedValue([draft, { ...pub, created_at: new Date() }]);
    const rows = await service.listDatasets();
    expect(rows[0].diff_vs_published).toMatchObject({ node_delta: 0 });
    expect(rows[1].diff_vs_published).toBeNull();
  });

  describe('suggestions', () => {
    const ptr = (over: any = {}) => ({
      book_title: 'Brand New Book',
      author_name: 'Some Author',
      recommended_by: 'Reviewer A',
      reference_url: 'https://blog.example.com/post?utm_source=x#top',
      ...over,
    });

    it('stores a pointer-only suggestion as pending with a hashed IP and matched anchor', async () => {
      const { service, prisma, email } = make(publishedRow());
      await service.createSuggestion(ptr({ recommended_by: '  reviewer a ' }), 'hash');
      const data = prisma.recommendationSuggestion.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        book_title: 'Brand New Book',
        author_name: 'Some Author',
        recommended_by: 'reviewer a',
        reference_url: 'https://blog.example.com/post?utm_source=x#top',
        normalized_url: 'https://blog.example.com/post',
        matched_anchor_node_id: 'rev-a',
        node_id: 'rev-a',
        ip_hash: 'hash',
        status: 'pending',
      });
      expect(data).not.toHaveProperty('note');
      await new Promise((r) => setImmediate(r));
      expect(email.send).toHaveBeenCalled();
    });

    it('matches the anchor by id too, and prefers a person over a book of the same name', async () => {
      const { service, prisma } = make(publishedRow());
      await service.createSuggestion(ptr({ recommended_by: 'AUTH-B' }), null);
      expect(prisma.recommendationSuggestion.create.mock.calls[0][0].data.matched_anchor_node_id).toBe('auth-b');
      const row: any = publishedRow();
      row.payload.nodes.push({ id: 'book-twin', type: 'book', name: 'Author B', indie_status: 'indie', hop: 3 });
      const m = make(row);
      await m.service.createSuggestion(ptr({ recommended_by: 'Author B' }), null);
      expect(m.prisma.recommendationSuggestion.create.mock.calls[0][0].data.matched_anchor_node_id).toBe('auth-b');
    });

    it('stores null anchor when recommended_by is not in the graph', async () => {
      const { service, prisma } = make(publishedRow());
      await service.createSuggestion(ptr({ recommended_by: 'Nobody Known' }), null);
      expect(prisma.recommendationSuggestion.create.mock.calls[0][0].data).toMatchObject({ node_id: null, matched_anchor_node_id: null });
    });

    it('sanitizes text fields and rejects ones that become empty', async () => {
      const { service, prisma } = make(publishedRow());
      await service.createSuggestion(ptr({ book_title: '<b>Bold</b>  Title\u0000', author_name: ' A\n B ' }), null);
      expect(prisma.recommendationSuggestion.create.mock.calls[0][0].data).toMatchObject({ book_title: 'Bold Title', author_name: 'A B' });
      await expect(service.createSuggestion(ptr({ book_title: '<i></i>' }), null)).rejects.toThrow(BadRequestException);
      await expect(service.createSuggestion(ptr({ recommended_by: '   ' }), null)).rejects.toThrow(BadRequestException);
    });

    it('rejects when nothing is published and on bad reference URLs', async () => {
      await expect(make().service.createSuggestion(ptr(), null)).rejects.toThrow('not open');
      const { service, prisma } = make(publishedRow());
      for (const u of ['http://x.test/a', 'javascript:alert(1)', 'https://localhost/a', 'https://10.0.0.1/a', 'https://bit.ly/a', 'https://u:p@x.test/a', 'nope']) {
        await expect(service.createSuggestion(ptr({ reference_url: u }), null)).rejects.toThrow(BadRequestException);
      }
      expect(prisma.recommendationSuggestion.create).not.toHaveBeenCalled();
    });

    it('refuses duplicates of open suggestions (url or title+author+recommender)', async () => {
      const { service, prisma } = make(publishedRow());
      prisma.recommendationSuggestion.findFirst.mockResolvedValue({ id: 'old' });
      await expect(service.createSuggestion(ptr(), null)).rejects.toThrow(new ConflictException('This recommendation pointer has already been suggested.'));
      const where = prisma.recommendationSuggestion.findFirst.mock.calls[0][0].where;
      expect(where.status).toEqual({ in: ['pending', 'accepted', 'new'] });
      expect(where.OR[0]).toEqual({ normalized_url: 'https://blog.example.com/post' });
      expect(where.OR[1].book_title).toEqual({ equals: 'Brand New Book', mode: 'insensitive' });
      expect(where.OR[1].author_name.mode).toBe('insensitive');
      expect(where.OR[1].recommended_by.mode).toBe('insensitive');
      expect(prisma.recommendationSuggestion.create).not.toHaveBeenCalled();
    });

    it('refuses a link already cited by a published edge (source or archive, normalized)', async () => {
      const row: any = publishedRow();
      row.payload.edges[0].archive_url = 'https://web.archive.org/web/1/rev.example/c';
      const { service } = make(row);
      const msg = 'This recommendation is already in the published graph.';
      await expect(service.createSuggestion(ptr({ reference_url: 'https://REV.example/c/?utm_campaign=z#frag' }), null)).rejects.toThrow(msg);
      await expect(service.createSuggestion(ptr({ reference_url: 'https://web.archive.org/web/1/rev.example/c' }), null)).rejects.toThrow(msg);
    });

    it('refuses a book the matched recommender already has an edge to', async () => {
      const { service } = make(publishedRow());
      await expect(
        service.createSuggestion(ptr({ book_title: 'book c', author_name: 'author b', recommended_by: 'Reviewer A', reference_url: 'https://other.example/x' }), null),
      ).rejects.toThrow(ConflictException);
    });

    it('allows the same book from a different recommender', async () => {
      const { service, prisma } = make(publishedRow());
      await service.createSuggestion(ptr({ book_title: 'Book C', author_name: 'Author B', recommended_by: 'Some Other Reviewer', reference_url: 'https://other.example/x' }), null);
      expect(prisma.recommendationSuggestion.create).toHaveBeenCalled();
    });

    it('never fails a submission because of email problems', async () => {
      const { service, email } = make(publishedRow());
      email.send.mockRejectedValue(new Error('smtp down'));
      await expect(service.createSuggestion(ptr(), null)).resolves.toMatchObject({ ok: true });
    });

    it('rate limits per hashed IP within the window', () => {
      const { service } = make();
      const t = 1_000_000;
      for (let i = 0; i < RATE_LIMIT_MAX; i++) expect(service.allow('h', t + i)).toBe(true);
      expect(service.allow('h', t + 10)).toBe(false);
      expect(service.allow('other', t + 10)).toBe(true);
      expect(service.allow('h', t + 16 * 60 * 1000)).toBe(true);
      expect(() => {
        for (let i = 0; i < 10; i++) service.enforceRateLimit('burst');
      }).toThrow(HttpException);
    });

    it('takes the first forwarded address and hashes it', () => {
      expect(RecommendationsService.clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, ip: '9.9.9.9' })).toBe('1.2.3.4');
      expect(RecommendationsService.clientIp({ headers: {}, ip: '9.9.9.9' })).toBe('9.9.9.9');
      expect(RecommendationsService.hashIp('1.2.3.4')).toMatch(/^[0-9a-f]{64}$/);
    });

    it('filters and paginates the admin list (legacy statuses still filter)', async () => {
      const { service, prisma } = make();
      await service.listSuggestions({ status: 'pending', limit: 9999 });
      expect(prisma.recommendationSuggestion.findMany.mock.calls[0][0]).toMatchObject({ where: { status: 'pending' }, take: 200 });
      await service.listSuggestions({ status: 'dismissed' });
      expect(prisma.recommendationSuggestion.findMany.mock.calls[1][0].where).toEqual({ status: 'dismissed' });
      await service.listSuggestions({ status: 'bogus' });
      expect(prisma.recommendationSuggestion.findMany.mock.calls[2][0].where).toEqual({});
    });

    it('lists for the bot without note or ip_hash, with since/offset/limit', async () => {
      const { service, prisma } = make();
      prisma.recommendationSuggestion.count.mockResolvedValue(7);
      const res = await service.listSuggestionsForAgent({ status: 'pending', since: '2026-12-01T00:00:00Z', limit: 10, offset: 20 });
      const arg = prisma.recommendationSuggestion.findMany.mock.calls[0][0];
      expect(arg).toMatchObject({ where: { status: 'pending', created_at: { gte: new Date('2026-12-01T00:00:00Z') } }, skip: 20, take: 10 });
      expect(Object.keys(arg.select).sort()).toEqual(
        ['applied_in_wave', 'author_name', 'book_title', 'created_at', 'id', 'matched_anchor_node_id', 'recommended_by', 'reference_url', 'resulting_edge_id', 'status', 'triage_reason', 'triaged_at'],
      );
      expect(arg.select).not.toHaveProperty('note');
      expect(arg.select).not.toHaveProperty('ip_hash');
      expect(res).toMatchObject({ total: 7, offset: 20, limit: 10 });
    });

    it('triages a suggestion: status, reason, timestamp, wave and edge; audited', async () => {
      const { service, prisma, audit } = make();
      prisma.recommendationSuggestion.findUnique.mockResolvedValue(null);
      await expect(service.updateSuggestion('s', { status: 'accepted' })).rejects.toThrow(NotFoundException);
      prisma.recommendationSuggestion.findUnique.mockResolvedValue({ id: 's', status: 'pending' });
      const row: any = await service.updateSuggestion('s', { status: 'accepted', triage_reason: '  Added <wave 3>  ', applied_in_wave: 3, resulting_edge_id: 'e-9' }, 'u1').catch((e) => e);
      expect(row).toBeInstanceOf(BadRequestException); // HTML refused, not stripped
      const ok: any = await service.updateSuggestion('s', { status: 'accepted', triage_reason: '  Added   in wave 3  ', applied_in_wave: 3, resulting_edge_id: 'e-9' }, 'u1');
      const data = prisma.recommendationSuggestion.update.mock.calls[0][0].data;
      expect(data).toMatchObject({ status: 'accepted', triage_reason: 'Added in wave 3', applied_in_wave: 3, resulting_edge_id: 'e-9' });
      expect(data.triaged_at).toBeInstanceOf(Date);
      expect(ok.status).toBe('accepted');
      expect(prisma.recommendationSuggestion.update.mock.calls[0][0].select).not.toHaveProperty('ip_hash');
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'recommendations.suggestion_updated', user_id: 'u1' }));
    });

    it('leaves untouched triage fields alone, clears triaged_at on pending, rejects unknown status', async () => {
      const { service, prisma } = make();
      prisma.recommendationSuggestion.findUnique.mockResolvedValue({ id: 's', status: 'rejected' });
      await service.updateSuggestion('s', { status: 'pending' });
      const data = prisma.recommendationSuggestion.update.mock.calls[0][0].data;
      expect(data).toEqual({ status: 'pending', triaged_at: null });
      await expect(service.updateSuggestion('s', { status: 'bogus' })).rejects.toThrow(BadRequestException);
    });

    it('exports RFC 4180 CSV without IP hashes', async () => {
      const { service, prisma } = make();
      prisma.recommendationSuggestion.findMany.mockResolvedValue([
        { id: 's1', created_at: new Date('2026-01-01T00:00:00Z'), status: 'new', node_id: 'a', node_name: 'A, "Q"', suggested_url: null, note: 'line1\nline2', ip_hash: 'secret', book_title: 'T', reference_url: 'https://x.test/a' },
        { id: 's2', created_at: new Date('2026-01-02T00:00:00Z'), status: 'new', node_id: 'a', node_name: 'A', suggested_url: null, note: '=HYPERLINK("x")', ip_hash: 'secret' },
      ]);
      const csv = await service.exportSuggestionsCsv();
      expect(csv.split('\r\n')[0]).toBe('id,created_at,status,node_id,node_name,suggested_url,note,book_title,author_name,recommended_by,reference_url,matched_anchor_node_id,triage_reason,triaged_at,applied_in_wave,resulting_edge_id');
      expect(csv).toContain('https://x.test/a');
      expect(csv).toContain('"A, ""Q"""');
      expect(csv).toContain('"line1\nline2"');
      expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
      expect(csv).not.toContain('secret');
    });

    it('escapes csv fields', () => {
      expect(csvField(null)).toBe('');
      expect(csvField('plain')).toBe('plain');
      expect(csvField('a,b')).toBe('"a,b"');
    });
  });
});

describe('RecommendationsService — backing page gate', () => {
  const page = (over: any = {}) => ({ id: 'pg', slug: 'recommendations', title: 'R', status: 'published', visibility: 'public', parent_id: null, ...over });
  const setup = (p: any) => {
    const m = make();
    m.prisma.page.findFirst.mockResolvedValue(p);
    return m.service;
  };
  const user = { id: 'u1' };

  it('404 when there is no backing page or it is unpublished', async () => {
    await expect(setup(null).assertBackingPageAccess(undefined, false)).rejects.toThrow(NotFoundException);
    await expect(setup(page({ status: 'draft' })).assertBackingPageAccess(undefined, true)).rejects.toThrow(NotFoundException);
    await expect(setup(page({ status: 'archived' })).assertBackingPageAccess(user, true)).rejects.toThrow(NotFoundException);
  });

  it('public: anyone, shared-cacheable only for anonymous callers', async () => {
    const s = setup(page());
    expect((await s.assertBackingPageAccess(undefined, false)).cacheable).toBe(true);
    expect((await s.assertBackingPageAccess(user, false)).cacheable).toBe(false);
  });

  it('logged_in_only: 404 anonymous, allowed (never cacheable) when signed in', async () => {
    const s = setup(page({ visibility: 'logged_in_only' }));
    await expect(s.assertBackingPageAccess(undefined, false)).rejects.toThrow(NotFoundException);
    expect((await s.assertBackingPageAccess(user, false)).cacheable).toBe(false);
  });

  it('admin_only: 404 for non-admins (signed in or not), allowed for admins (never cacheable)', async () => {
    const s = setup(page({ visibility: 'admin_only' }));
    await expect(s.assertBackingPageAccess(undefined, false)).rejects.toThrow(NotFoundException);
    await expect(s.assertBackingPageAccess(user, false)).rejects.toThrow(NotFoundException);
    expect((await s.assertBackingPageAccess(user, true)).cacheable).toBe(false);
  });

  it('resolves the full nested path for the admin banner', async () => {
    const m = make();
    m.prisma.page.findFirst.mockResolvedValue(page({ slug: 'recs', parent_id: 'b' }));
    m.prisma.page.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === 'b' ? { slug: 'books', parent_id: 'a' } : where.id === 'a' ? { slug: 'library', parent_id: null } : null);
    expect(await m.service.getBackingPage()).toMatchObject({ id: 'pg', path: '/library/books/recs', visibility: 'public' });
    m.prisma.page.findFirst.mockResolvedValue(null);
    expect(await m.service.getBackingPage()).toBeNull();
  });
});
