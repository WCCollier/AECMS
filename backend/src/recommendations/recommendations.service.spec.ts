import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import { RATE_LIMIT_MAX, RecommendationsService, csvField } from './recommendations.service';
import { validDataset } from './fixtures';
import { parseDataset } from './dataset.schema';

function make(published: any = null) {
  const prisma: any = {
    recommendationDataset: {
      create: jest.fn(async ({ data }: any) => ({ id: 'd1', ...data })),
      findFirst: jest.fn().mockResolvedValue(published),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    recommendationSuggestion: {
      create: jest.fn(async ({ data }: any) => ({ id: 's1', ...data })),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn(async ({ data }: any) => ({ id: 's1', ...data })),
      count: jest.fn().mockResolvedValue(0),
    },
    capability: { findUnique: jest.fn().mockResolvedValue({ id: 'c' }) },
    roleCapability: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([{ email: 'o@x.test' }]) },
    $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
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
    await expect(service.publish('p', 'u')).rejects.toThrow(BadRequestException);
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
    it('stores a valid suggestion with a hashed IP only', async () => {
      const { service, prisma, email } = make(publishedRow());
      await service.createSuggestion({ node_id: 'rev-a', suggested_url: 'https://x.test/a', note: 'hi' }, 'hash');
      expect(prisma.recommendationSuggestion.create.mock.calls[0][0].data).toMatchObject({ node_id: 'rev-a', node_name: 'Reviewer A', ip_hash: 'hash', status: 'new' });
      await new Promise((r) => setImmediate(r));
      expect(email.send).toHaveBeenCalled();
    });

    it('rejects when nothing is published, unknown or book nodes, and non-https links', async () => {
      await expect(make().service.createSuggestion({ node_id: 'rev-a', note: 'x' }, null)).rejects.toThrow(BadRequestException);
      const { service } = make(publishedRow());
      await expect(service.createSuggestion({ node_id: 'ghost', note: 'x' }, null)).rejects.toThrow('Unknown person');
      await expect(service.createSuggestion({ node_id: 'book-c', note: 'x' }, null)).rejects.toThrow('Unknown person');
      await expect(service.createSuggestion({ node_id: 'rev-a', suggested_url: 'http://x.test' }, null)).rejects.toThrow('https');
      await expect(service.createSuggestion({ node_id: 'rev-a', suggested_url: 'javascript:alert(1)' }, null)).rejects.toThrow('https');
      await expect(service.createSuggestion({ node_id: 'rev-a' }, null)).rejects.toThrow('link or a note');
    });

    it('never fails a submission because of email problems', async () => {
      const { service, email } = make(publishedRow());
      email.send.mockRejectedValue(new Error('smtp down'));
      await expect(service.createSuggestion({ node_id: 'rev-a', note: 'x' }, null)).resolves.toMatchObject({ ok: true });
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

    it('filters, paginates and updates status', async () => {
      const { service, prisma } = make();
      await service.listSuggestions({ status: 'new', limit: 9999 });
      expect(prisma.recommendationSuggestion.findMany.mock.calls[0][0]).toMatchObject({ where: { status: 'new' }, take: 200 });
      await service.listSuggestions({ status: 'bogus' });
      expect(prisma.recommendationSuggestion.findMany.mock.calls[1][0].where).toEqual({});
      prisma.recommendationSuggestion.findUnique.mockResolvedValue(null);
      await expect(service.updateSuggestion('s', 'applied')).rejects.toThrow(NotFoundException);
      prisma.recommendationSuggestion.findUnique.mockResolvedValue({ id: 's', status: 'new' });
      expect(await service.updateSuggestion('s', 'applied')).toEqual({ id: 's1', status: 'applied' });
    });

    it('exports RFC 4180 CSV without IP hashes', async () => {
      const { service, prisma } = make();
      prisma.recommendationSuggestion.findMany.mockResolvedValue([
        { id: 's1', created_at: new Date('2026-01-01T00:00:00Z'), status: 'new', node_id: 'a', node_name: 'A, "Q"', suggested_url: null, note: 'line1\nline2', ip_hash: 'secret' },
        { id: 's2', created_at: new Date('2026-01-02T00:00:00Z'), status: 'new', node_id: 'a', node_name: 'A', suggested_url: null, note: '=HYPERLINK("x")', ip_hash: 'secret' },
      ]);
      const csv = await service.exportSuggestionsCsv();
      expect(csv.split('\r\n')[0]).toBe('id,created_at,status,node_id,node_name,suggested_url,note');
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
