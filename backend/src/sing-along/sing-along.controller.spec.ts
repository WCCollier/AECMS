import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { PUBLIC_CACHE_KEY } from '../common/public-cache.interceptor';
import { SingAlongAdminController, SingAlongController } from './sing-along.controller';

const caps = (ctrl: any): string[] => Reflect.getMetadataKeys(ctrl).flatMap((k) => Reflect.getMetadata(k, ctrl)).flat().filter((v) => typeof v === 'string');

function make(cacheable = true) {
  const service: any = {
    assertBackingPageAccess: jest.fn().mockResolvedValue({ page: {}, cacheable }),
    listPublic: jest.fn().mockResolvedValue({ songs: [], tags: [] }),
    getPublic: jest.fn().mockResolvedValue({ slug: 'a' }),
    getBackingPage: jest.fn(),
    listAdmin: jest.fn().mockResolvedValue({ songs: [] }),
    getAdmin: jest.fn(),
    create: jest.fn().mockResolvedValue({ id: 'n' }),
    update: jest.fn(),
    setStatus: jest.fn(),
    remove: jest.fn(),
  };
  const capabilities: any = { canAny: jest.fn().mockResolvedValue(false) };
  return { ctrl: new SingAlongController(service, capabilities), admin: new SingAlongAdminController(service), service, capabilities };
}

describe('SingAlongController', () => {
  it('caches both public routes for 60s', () => {
    for (const m of ['list', 'one']) expect(Reflect.getMetadata(PUBLIC_CACHE_KEY, (SingAlongController.prototype as any)[m])).toBe(60);
  });

  it('passes the tag filter through and marks anonymous public answers cacheable', async () => {
    const { ctrl, service } = make();
    const res = { setHeader: jest.fn() };
    await ctrl.list('christmas', undefined, res);
    expect(service.listPublic).toHaveBeenCalledWith('christmas');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=60, s-maxage=60');
  });

  it('never lets a shared cache store a gated answer', async () => {
    const { ctrl } = make(false);
    const res = { setHeader: jest.fn() };
    await ctrl.one('a', { id: 'u' }, res);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });

  it('checks page-manager access only for signed-in callers and serves nothing when the page is hidden', async () => {
    const { ctrl, service, capabilities } = make();
    await ctrl.list(undefined, undefined);
    expect(capabilities.canAny).not.toHaveBeenCalled();
    await ctrl.list(undefined, { id: 'u' });
    expect(capabilities.canAny).toHaveBeenCalled();
    service.assertBackingPageAccess.mockRejectedValue(new NotFoundException());
    await expect(ctrl.one('a')).rejects.toThrow(NotFoundException);
    expect(service.getPublic).not.toHaveBeenCalled();
  });
});

describe('SingAlongAdminController', () => {
  it('is gated on sing_along.publish as a whole', () => {
    expect(caps(SingAlongAdminController)).toContain('sing_along.publish');
    expect(Reflect.getMetadata('path', SingAlongAdminController)).toBe('admin/sing-along');
  });

  it('delegates with the acting user', async () => {
    const { admin, service } = make();
    const req = { user: { id: 'u1' } };
    await admin.create({ a: 1 }, req);
    await admin.update('i', { b: 1 }, req);
    await admin.status('i', { status: 'published' }, req);
    await admin.remove('i', req);
    expect(service.create).toHaveBeenCalledWith({ a: 1 }, 'u1');
    expect(service.update).toHaveBeenCalledWith('i', { b: 1 }, 'u1');
    expect(service.setStatus).toHaveBeenCalledWith('i', { status: 'published' }, 'u1');
    expect(service.remove).toHaveBeenCalledWith('i', 'u1');
  });
});
