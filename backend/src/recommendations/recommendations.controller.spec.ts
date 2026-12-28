import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateSuggestionDto, UpdateSuggestionDto } from './dto';
import { RecommendationsController } from './recommendations.controller';
import { PUBLIC_CACHE_KEY } from '../common/public-cache.interceptor';
import { PublicSettingsController, SettingsController } from '../settings/settings.controller';
import { CALLOUT_DEFAULTS, sanitizeCalloutUpdates } from './callout-settings';

const caps = (ctrl: any, method: string): string[] => Reflect.getMetadata('capabilities', ctrl.prototype[method]) ?? Reflect.getMetadataKeys(ctrl.prototype[method]).flatMap((k) => Reflect.getMetadata(k, ctrl.prototype[method]));

function make() {
  const service: any = {
    getReadingListMode: jest.fn().mockResolvedValue('off'),
    getPublicGraph: jest.fn().mockResolvedValue({ published: false, dataset: null }),
    assertBackingPageAccess: jest.fn().mockResolvedValue({ page: {}, cacheable: true }),
    getBackingPage: jest.fn().mockResolvedValue({ id: 'p1', path: '/recommendations' }),
    enforceRateLimit: jest.fn(),
    createSuggestion: jest.fn().mockResolvedValue({ ok: true }),
    updateSuggestion: jest.fn().mockResolvedValue({ id: 's' }),
    createDraft: jest.fn().mockResolvedValue({ id: 'd' }),
    publish: jest.fn().mockResolvedValue({}),
    exportSuggestionsCsv: jest.fn().mockResolvedValue('a,b\r\n'),
  };
  const captcha: any = { verifyRequired: jest.fn().mockResolvedValue(undefined) };
  const capabilities: any = { canAny: jest.fn().mockResolvedValue(false) };
  return { ctrl: new RecommendationsController(service, captcha, capabilities), service, captcha, capabilities };
}

describe('RecommendationsController', () => {
  it('caches the public graph for 60s', () => {
    expect(Reflect.getMetadata(PUBLIC_CACHE_KEY, RecommendationsController.prototype.graph)).toBe(60);
    for (const m of ['pageInfo', 'list', 'upload', 'publish', 'remove', 'suggestions', 'exportCsv', 'updateSuggestion', 'suggest']) {
      expect(Reflect.getMetadata(PUBLIC_CACHE_KEY, (RecommendationsController.prototype as any)[m])).toBeUndefined();
    }
  });

  it('gates every admin route on recommendations.publish', () => {
    for (const m of ['pageInfo', 'list', 'upload', 'publish', 'remove', 'suggestions', 'exportCsv', 'updateSuggestion']) {
      expect(caps(RecommendationsController, m)).toContain('recommendations.publish');
    }
    expect(caps(RecommendationsController, 'suggest')).not.toContain('recommendations.publish');
  });

  it('answers the empty state with a normal response', async () => {
    expect(await make().ctrl.graph(undefined, { setHeader: jest.fn() })).toEqual({ published: false, dataset: null, features: { reading_list: 'off' } });
  });

  it('silently accepts honeypot submissions without storing', async () => {
    const { ctrl, service, captcha } = make();
    expect(await ctrl.suggest({ book_title: 'B', website: 'http://spam' } as any, { headers: {} })).toEqual({ ok: true });
    expect(await ctrl.suggest({ book_title: 'B', company: 'ACME' } as any, { headers: {} })).toEqual({ ok: true });
    expect(service.createSuggestion).not.toHaveBeenCalled();
    expect(captcha.verifyRequired).not.toHaveBeenCalled();
  });

  it('verifies the captcha (fail-closed) before storing, with a hashed IP', async () => {
    const { ctrl, service, captcha } = make();
    await ctrl.suggest({ book_title: 'B', author_name: 'A', recommended_by: 'R', reference_url: 'https://x.test/a', captchaToken: 't' } as any, { headers: { 'x-forwarded-for': '1.2.3.4' } });
    expect(captcha.verifyRequired).toHaveBeenCalledWith('t');
    const hash = service.createSuggestion.mock.calls[0][1];
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('1.2.3.4');

    captcha.verifyRequired.mockRejectedValue(new ServiceUnavailableException('CAPTCHA is not configured'));
    service.createSuggestion.mockClear();
    await expect(ctrl.suggest({ book_title: 'B', author_name: 'A', recommended_by: 'R', reference_url: 'https://x.test/a' } as any, { headers: {} })).rejects.toThrow(ServiceUnavailableException);
    expect(service.createSuggestion).not.toHaveBeenCalled();
  });

  it('rate limits before spending a captcha check', async () => {
    const { ctrl, service, captcha } = make();
    service.enforceRateLimit.mockImplementation(() => {
      throw new Error('429');
    });
    await expect(ctrl.suggest({ book_title: 'B' } as any, { headers: {} })).rejects.toThrow('429');
    expect(captcha.verifyRequired).not.toHaveBeenCalled();
  });

  it('exports CSV with download headers', async () => {
    const { ctrl } = make();
    const res: any = { setHeader: jest.fn(), send: jest.fn() };
    await ctrl.exportCsv(res);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv; charset=utf-8');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', 'attachment; filename="recommendation-suggestions.csv"');
    expect(res.send).toHaveBeenCalledWith('a,b\r\n');
  });

  it('passes the pointer fields (and a hashed ip) to the service, never a note', async () => {
    const { ctrl, service } = make();
    const dto: any = { book_title: 'B', author_name: 'A', recommended_by: 'R', reference_url: 'https://x.test/a', captchaToken: 't' };
    expect(await ctrl.suggest(dto, { headers: {} })).toEqual({ ok: true });
    expect(service.createSuggestion).toHaveBeenCalledWith(dto, expect.stringMatching(/^[0-9a-f]{64}$/));
  });

  it('surfaces duplicate conflicts from the service (409) after captcha', async () => {
    const { ctrl, service } = make();
    service.createSuggestion.mockRejectedValue(new ConflictException('dup'));
    await expect(ctrl.suggest({ book_title: 'B' } as any, { headers: {} })).rejects.toThrow(ConflictException);
  });

  it('passes the whole triage body and acting user to updateSuggestion', async () => {
    const { ctrl, service } = make();
    const dto: any = { status: 'accepted', triage_reason: 'ok', applied_in_wave: 2, resulting_edge_id: 'e1' };
    await ctrl.updateSuggestion('s1', dto, { user: { id: 'u1' } });
    expect(service.updateSuggestion).toHaveBeenCalledWith('s1', dto, 'u1');
  });

  it('passes the acting user to publish', async () => {
    const { ctrl, service } = make();
    await ctrl.publish('d', { user: { id: 'u1' } });
    expect(service.publish).toHaveBeenCalledWith('d', 'u1');
  });
});

describe('RecommendationsController — backing page gate', () => {
  it('refuses the graph and suggestions with 404 when the page gate says so', async () => {
    const { ctrl, service, captcha } = make();
    service.assertBackingPageAccess.mockRejectedValue(new NotFoundException());
    await expect(ctrl.graph(undefined, { setHeader: jest.fn() })).rejects.toThrow(NotFoundException);
    expect(service.getPublicGraph).not.toHaveBeenCalled();
    await expect(ctrl.suggest({ book_title: 'B' } as any, { headers: {} })).rejects.toThrow(NotFoundException);
    expect(captcha.verifyRequired).not.toHaveBeenCalled();
    expect(service.createSuggestion).not.toHaveBeenCalled();
  });

  it('public + anonymous: shared-cacheable headers', async () => {
    const { ctrl, service } = make();
    const res = { setHeader: jest.fn() };
    await ctrl.graph(undefined, res);
    expect(service.assertBackingPageAccess).toHaveBeenCalledWith(undefined, false);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=60, s-maxage=60');
  });

  it('non-cacheable (members/admin pages, or any signed-in caller): private, no-store, admin flag from page capabilities', async () => {
    const { ctrl, service, capabilities } = make();
    service.assertBackingPageAccess.mockResolvedValue({ page: {}, cacheable: false });
    capabilities.canAny.mockResolvedValue(true);
    const res = { setHeader: jest.fn() };
    await ctrl.graph({ id: 'u1' }, res);
    expect(service.assertBackingPageAccess).toHaveBeenCalledWith({ id: 'u1' }, true);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });

  it('suggest passes the request user through the gate', async () => {
    const { ctrl, service } = make();
    await ctrl.suggest({ book_title: 'B', author_name: 'A', recommended_by: 'R', reference_url: 'https://x.test/a', captchaToken: 't' } as any, { headers: {}, user: { id: 'u1' } });
    expect(service.assertBackingPageAccess).toHaveBeenCalledWith({ id: 'u1' }, false);
  });

  it('exposes the backing page to admins', async () => {
    expect(await make().ctrl.pageInfo()).toEqual({ id: 'p1', path: '/recommendations' });
  });
});

describe('recommendations callout settings', () => {
  it('serves defaults for every key when unset', async () => {
    const ctrl = new PublicSettingsController({ getEffective: jest.fn().mockResolvedValue('') } as any);
    const res = await ctrl.getRecommendations();
    expect(Object.keys(res)).toHaveLength(8);
    expect(res).toEqual(CALLOUT_DEFAULTS);
  });

  it('serves stored overrides', async () => {
    const ctrl = new PublicSettingsController({ getEffective: jest.fn(async (k: string) => (k === 'recommendations.support_heading' ? 'Hi' : '')) } as any);
    expect((await ctrl.getRecommendations())['recommendations.support_heading']).toBe('Hi');
  });

  it('PATCH is gated and only writes recommendations.* keys', async () => {
    expect(caps(SettingsController, 'updateRecommendations')).toContain('recommendations.publish');
    const settings: any = { set: jest.fn().mockResolvedValue(undefined) };
    const ctrl = new SettingsController(settings, {} as any);
    await ctrl.updateRecommendations({ updates: { 'recommendations.substack_heading': 'Hello', 'general.site_title': 'hax', 'payment.stripe_secret_key_enc': 'x' } }, { user: { id: 'u' } });
    expect(settings.set).toHaveBeenCalledWith({ 'recommendations.substack_heading': 'Hello' }, 'u');
  });

  it('resolves the suggestion intro default, custom value, and saves it via the gated endpoint', async () => {
    const k = 'recommendations.suggestion_intro';
    expect(CALLOUT_DEFAULTS[k]).toBe("Found a new or updated recommendation from someone already in this graph? We'll check it out! Tell us where to find that person's recommendation and we'll go read it and update the graph.");
    const unset = new PublicSettingsController({ getEffective: jest.fn().mockResolvedValue('') } as any);
    expect((await unset.getRecommendations())[k]).toBe(CALLOUT_DEFAULTS[k]);
    const store: Record<string, string> = {};
    const settings: any = { set: jest.fn(async (u: Record<string, string>) => Object.assign(store, u)), getEffective: jest.fn(async (key: string) => store[key] ?? '') };
    await new SettingsController(settings, {} as any).updateRecommendations({ updates: { [k]: '  Custom intro  ' } }, { user: { id: 'u' } });
    expect(store[k]).toBe('Custom intro');
    expect((await new PublicSettingsController(settings).getRecommendations())[k]).toBe('Custom intro');
    await new SettingsController(settings, {} as any).updateRecommendations({ updates: { [k]: '' } }, { user: { id: 'u' } });
    expect((await new PublicSettingsController(settings).getRecommendations())[k]).toBe(CALLOUT_DEFAULTS[k]);
  });

  it('validates the suggestion intro: 1000 max, no HTML', () => {
    const k = 'recommendations.suggestion_intro';
    expect(sanitizeCalloutUpdates({ [k]: 'x'.repeat(1000) })[k]).toHaveLength(1000);
    expect(() => sanitizeCalloutUpdates({ [k]: 'x'.repeat(1001) })).toThrow(BadRequestException);
    expect(() => sanitizeCalloutUpdates({ [k]: 'hi <script>x</script>' })).toThrow(BadRequestException);
    expect(sanitizeCalloutUpdates({ [k]: '   ' })).toEqual({ [k]: '' });
  });

  it('validates urls and plain text, allowing empty to revert', () => {
    expect(sanitizeCalloutUpdates({ 'recommendations.substack_url': '' })).toEqual({ 'recommendations.substack_url': '' });
    expect(() => sanitizeCalloutUpdates({ 'recommendations.substack_url': 'http://x.test' })).toThrow(BadRequestException);
    expect(() => sanitizeCalloutUpdates({ 'recommendations.support_stripe_url': 'javascript:alert(1)' })).toThrow(BadRequestException);
    expect(() => sanitizeCalloutUpdates({ 'recommendations.support_body': '<b>x</b>' })).toThrow(BadRequestException);
    expect(() => sanitizeCalloutUpdates({ 'recommendations.support_body': 'x'.repeat(501) })).toThrow(BadRequestException);
    expect(sanitizeCalloutUpdates({ 'recommendations.substack_url': ' https://a.test ' })).toEqual({ 'recommendations.substack_url': 'https://a.test' });
  });
});

describe('suggestion DTOs', () => {
  const good = { book_title: 'B', author_name: 'A', recommended_by: 'R', reference_url: 'https://x.test/a' };
  const errs = async (cls: any, body: any) => (await validate(plainToInstance(cls, body))).map((e) => e.property).sort();

  it('requires the four pointer fields and bounds their length', async () => {
    expect(await errs(CreateSuggestionDto, good)).toEqual([]);
    expect(await errs(CreateSuggestionDto, {})).toEqual(['author_name', 'book_title', 'recommended_by', 'reference_url']);
    expect(await errs(CreateSuggestionDto, { ...good, book_title: 'x'.repeat(201) })).toEqual(['book_title']);
    expect(await errs(CreateSuggestionDto, { ...good, author_name: 'x'.repeat(151) })).toEqual(['author_name']);
    expect(await errs(CreateSuggestionDto, { ...good, recommended_by: 'x'.repeat(151) })).toEqual(['recommended_by']);
    expect(await errs(CreateSuggestionDto, { ...good, reference_url: 'h'.repeat(2049) })).toEqual(['reference_url']);
    expect(await errs(CreateSuggestionDto, { ...good, captchaToken: 'x'.repeat(4001) })).toEqual(['captchaToken']);
  });

  it('has no free-text note field', () => {
    expect(plainToInstance(CreateSuggestionDto, { ...good, note: 'hi' })).not.toHaveProperty('note', undefined);
    expect(Object.getOwnPropertyNames(new CreateSuggestionDto())).not.toContain('note');
  });

  it('validates triage updates, accepting new and legacy statuses', async () => {
    for (const status of ['pending', 'accepted', 'rejected', 'deferred', 'new', 'dismissed']) {
      expect(await errs(UpdateSuggestionDto, { status })).toEqual([]);
    }
    expect(await errs(UpdateSuggestionDto, { status: 'bogus' })).toEqual(['status']);
    expect(await errs(UpdateSuggestionDto, { status: 'accepted', triage_reason: 'x'.repeat(301), applied_in_wave: 0, resulting_edge_id: 'e'.repeat(101) })).toEqual(
      ['applied_in_wave', 'resulting_edge_id', 'triage_reason'],
    );
  });
});
