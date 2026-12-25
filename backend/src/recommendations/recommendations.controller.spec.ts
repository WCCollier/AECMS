import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { RecommendationsController } from './recommendations.controller';
import { PUBLIC_CACHE_KEY } from '../common/public-cache.interceptor';
import { PublicSettingsController, SettingsController } from '../settings/settings.controller';
import { CALLOUT_DEFAULTS, sanitizeCalloutUpdates } from './callout-settings';

const caps = (ctrl: any, method: string): string[] => Reflect.getMetadata('capabilities', ctrl.prototype[method]) ?? Reflect.getMetadataKeys(ctrl.prototype[method]).flatMap((k) => Reflect.getMetadata(k, ctrl.prototype[method]));

function make() {
  const service: any = {
    getPublicGraph: jest.fn().mockResolvedValue({ published: false, dataset: null }),
    enforceRateLimit: jest.fn(),
    createSuggestion: jest.fn().mockResolvedValue({ ok: true }),
    createDraft: jest.fn().mockResolvedValue({ id: 'd' }),
    publish: jest.fn().mockResolvedValue({}),
    exportSuggestionsCsv: jest.fn().mockResolvedValue('a,b\r\n'),
  };
  const captcha: any = { verifyRequired: jest.fn().mockResolvedValue(undefined) };
  return { ctrl: new RecommendationsController(service, captcha), service, captcha };
}

describe('RecommendationsController', () => {
  it('caches the public graph for 60s', () => {
    expect(Reflect.getMetadata(PUBLIC_CACHE_KEY, RecommendationsController.prototype.graph)).toBe(60);
    for (const m of ['list', 'upload', 'publish', 'remove', 'suggestions', 'exportCsv', 'updateSuggestion', 'suggest']) {
      expect(Reflect.getMetadata(PUBLIC_CACHE_KEY, (RecommendationsController.prototype as any)[m])).toBeUndefined();
    }
  });

  it('gates every admin route on recommendations.publish', () => {
    for (const m of ['list', 'upload', 'publish', 'remove', 'suggestions', 'exportCsv', 'updateSuggestion']) {
      expect(caps(RecommendationsController, m)).toContain('recommendations.publish');
    }
    expect(caps(RecommendationsController, 'suggest')).not.toContain('recommendations.publish');
  });

  it('answers the empty state with a normal response', async () => {
    expect(await make().ctrl.graph()).toEqual({ published: false, dataset: null });
  });

  it('silently accepts honeypot submissions without storing', async () => {
    const { ctrl, service, captcha } = make();
    expect(await ctrl.suggest({ node_id: 'a', website: 'http://spam' } as any, { headers: {} })).toEqual({ ok: true });
    expect(await ctrl.suggest({ node_id: 'a', company: 'ACME' } as any, { headers: {} })).toEqual({ ok: true });
    expect(service.createSuggestion).not.toHaveBeenCalled();
    expect(captcha.verifyRequired).not.toHaveBeenCalled();
  });

  it('verifies the captcha (fail-closed) before storing, with a hashed IP', async () => {
    const { ctrl, service, captcha } = make();
    await ctrl.suggest({ node_id: 'a', note: 'x', captchaToken: 't' } as any, { headers: { 'x-forwarded-for': '1.2.3.4' } });
    expect(captcha.verifyRequired).toHaveBeenCalledWith('t');
    const hash = service.createSuggestion.mock.calls[0][1];
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('1.2.3.4');

    captcha.verifyRequired.mockRejectedValue(new ServiceUnavailableException('CAPTCHA is not configured'));
    service.createSuggestion.mockClear();
    await expect(ctrl.suggest({ node_id: 'a', note: 'x' } as any, { headers: {} })).rejects.toThrow(ServiceUnavailableException);
    expect(service.createSuggestion).not.toHaveBeenCalled();
  });

  it('rate limits before spending a captcha check', async () => {
    const { ctrl, service, captcha } = make();
    service.enforceRateLimit.mockImplementation(() => {
      throw new Error('429');
    });
    await expect(ctrl.suggest({ node_id: 'a' } as any, { headers: {} })).rejects.toThrow('429');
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

  it('passes the acting user to publish', async () => {
    const { ctrl, service } = make();
    await ctrl.publish('d', { user: { id: 'u1' } });
    expect(service.publish).toHaveBeenCalledWith('d', 'u1');
  });
});

describe('recommendations callout settings', () => {
  it('serves defaults for every key when unset', async () => {
    const ctrl = new PublicSettingsController({ getEffective: jest.fn().mockResolvedValue('') } as any);
    const res = await ctrl.getRecommendations();
    expect(Object.keys(res)).toHaveLength(7);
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

  it('validates urls and plain text, allowing empty to revert', () => {
    expect(sanitizeCalloutUpdates({ 'recommendations.substack_url': '' })).toEqual({ 'recommendations.substack_url': '' });
    expect(() => sanitizeCalloutUpdates({ 'recommendations.substack_url': 'http://x.test' })).toThrow(BadRequestException);
    expect(() => sanitizeCalloutUpdates({ 'recommendations.support_stripe_url': 'javascript:alert(1)' })).toThrow(BadRequestException);
    expect(() => sanitizeCalloutUpdates({ 'recommendations.support_body': '<b>x</b>' })).toThrow(BadRequestException);
    expect(() => sanitizeCalloutUpdates({ 'recommendations.support_body': 'x'.repeat(501) })).toThrow(BadRequestException);
    expect(sanitizeCalloutUpdates({ 'recommendations.substack_url': ' https://a.test ' })).toEqual({ 'recommendations.substack_url': 'https://a.test' });
  });
});
