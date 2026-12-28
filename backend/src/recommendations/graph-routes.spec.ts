import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { PUBLIC_CACHE_KEY } from '../common/public-cache.interceptor';
import { FlagsDto, IdentifierDto, MergeNodeDto } from './dto';
import { RecommendationsController } from './recommendations.controller';

const proto: any = RecommendationsController.prototype;
const caps = (m: string): string[] => Reflect.getMetadataKeys(proto[m]).flatMap((k) => Reflect.getMetadata(k, proto[m])).filter((x) => typeof x === 'string');
const route = (m: string) => ({ path: Reflect.getMetadata('path', proto[m]) as string, method: Reflect.getMetadata('method', proto[m]) as number });
// RequestMethod: GET 0, POST 1, PUT 2, DELETE 3, PATCH 4

const NEW_ROUTES: [string, string, number][] = [
  ['plan', 'admin/datasets/:id/plan', 0],
  ['resolve', 'admin/datasets/:id/resolve', 1],
  ['rehearse', 'admin/datasets/:id/rehearse', 1],
  ['reapply', 'admin/datasets/:id/reapply', 1],
  ['exportGraph', 'admin/graph/export', 0],
  ['graphStatus', 'admin/graph/status', 0],
  ['backfill', 'admin/graph/backfill', 1],
  ['verify', 'admin/graph/verify', 0],
  ['nodes', 'admin/nodes', 0],
  ['node', 'admin/nodes/:id', 0],
  ['identifiers', 'admin/nodes/:id/identifiers', 0],
  ['addIdentifier', 'admin/nodes/:id/identifiers', 2],
  ['removeIdentifier', 'admin/nodes/:id/identifiers/:identifierId', 3],
  ['merge', 'admin/nodes/:id/merge', 1],
  ['getFlags', 'admin/flags', 0],
  ['setFlags', 'admin/flags', 2],
];

describe('graph admin routes (PRD 17, 8.9)', () => {
  it.each(NEW_ROUTES)('%s: %s is guarded Jwt -> Backstage -> Capability and needs recommendations.publish', (m, path, method) => {
    expect(route(m)).toEqual({ path, method });
    expect(Reflect.getMetadata('__guards__', proto[m])).toEqual([JwtAuthGuard, BackstageGuard, CapabilityGuard]);
    expect(caps(m)).toContain('recommendations.publish');
    expect(Reflect.getMetadata(PUBLIC_CACHE_KEY, proto[m])).toBeUndefined();
  });

  it('the upload route accepts a bare dataset or an { dataset, ...versioning } envelope', async () => {
    const svc: any = { createDraft: jest.fn().mockResolvedValue({ id: 'd' }) };
    const ctrl = new RecommendationsController(svc, {} as any, {} as any, {} as any);
    const req = { user: { id: 'u9' } };
    await ctrl.upload({ schema_version: 1, nodes: [], edges: [] }, req);
    expect(svc.createDraft).toHaveBeenLastCalledWith({ schema_version: 1, nodes: [], edges: [] }, 'u9');
    await ctrl.upload({ dataset: { nodes: [] }, label: 'L', base_revision: 4, supersedes_draft_id: 'old' }, req);
    expect(svc.createDraft).toHaveBeenLastCalledWith({ nodes: [] }, 'u9', expect.objectContaining({ label: 'L', base_revision: 4, supersedes_draft_id: 'old' }));
  });

  it('has no match-index route in PR 0 (it ships in PR 1)', () => {
    const paths = Object.getOwnPropertyNames(proto)
      .filter((n) => n !== 'constructor' && typeof Object.getOwnPropertyDescriptor(proto, n)?.value === 'function')
      .map((n) => route(n).path)
      .filter((p) => p !== undefined);
    expect(paths.filter((p) => String(p).includes('match-index'))).toEqual([]);
    expect(paths.filter((p) => String(p).startsWith('me'))).toEqual([]);
  });

  it('the public graph route is unchanged: optional JWT, 60 s public cache', () => {
    expect(route('graph')).toEqual({ path: 'graph', method: 0 });
    expect(Reflect.getMetadata(PUBLIC_CACHE_KEY, proto.graph)).toBe(60);
  });

  it('delegates with the acting user id', async () => {
    const g: any = Object.fromEntries(['plan', 'resolve', 'rehearse', 'reapply', 'backfill', 'merge', 'setFlags', 'addIdentifier', 'removeIdentifier'].map((k) => [k, jest.fn().mockResolvedValue({ k })]));
    const ctrl = new RecommendationsController({} as any, {} as any, {} as any, g);
    const req = { user: { id: 'u9' } };
    await ctrl.rehearse('d1', req);
    expect(g.rehearse).toHaveBeenCalledWith('d1', 'u9');
    await ctrl.resolve('d1', { import_plan: {} }, req);
    expect(g.resolve).toHaveBeenCalledWith('d1', { import_plan: {} }, 'u9');
    await ctrl.reapply('d1', req);
    expect(g.reapply).toHaveBeenCalledWith('d1', 'u9');
    await ctrl.backfill('true', req);
    expect(g.backfill).toHaveBeenCalledWith(true, 'u9');
    await ctrl.backfill(undefined, req);
    expect(g.backfill).toHaveBeenLastCalledWith(false, 'u9');
    await ctrl.merge('s', { loser_id: 'l', acknowledge: true }, req);
    expect(g.merge).toHaveBeenCalledWith('s', { loser_id: 'l', acknowledge: true }, 'u9');
    await ctrl.setFlags({ graph_source: 'dataset' }, req);
    expect(g.setFlags).toHaveBeenCalledWith({ graph_source: 'dataset' }, 'u9');
    await ctrl.removeIdentifier('n1', 'i1', req);
    expect(g.removeIdentifier).toHaveBeenCalledWith('n1', 'i1', 'u9');
  });
});

describe('DTO validation', () => {
  const errs = async (cls: any, body: any) => (await validate(plainToInstance(cls, body))).map((e) => e.property);
  it('flags accept only dataset or tables', async () => {
    expect(await errs(FlagsDto, { graph_source: 'tables' })).toEqual([]);
    expect(await errs(FlagsDto, { graph_source: 'dataset' })).toEqual([]);
    expect(await errs(FlagsDto, {})).toEqual([]);
    expect(await errs(FlagsDto, { graph_source: 'both' })).toEqual(['graph_source']);
  });
  it('merge needs a loser id; acknowledge must be boolean when present', async () => {
    expect(await errs(MergeNodeDto, { loser_id: 'x', acknowledge: true })).toEqual([]);
    expect(await errs(MergeNodeDto, {})).toEqual(['loser_id']);
    expect(await errs(MergeNodeDto, { loser_id: 'x', acknowledge: 'yes' })).toEqual(['acknowledge']);
  });
  it('identifier needs kind (<=24) and value (<=200)', async () => {
    expect(await errs(IdentifierDto, { kind: 'isbn', value: '9780756404741' })).toEqual([]);
    expect(await errs(IdentifierDto, { kind: 'k'.repeat(25), value: 'x' })).toEqual(['kind']);
    expect(await errs(IdentifierDto, { kind: 'isbn' })).toEqual(['value']);
  });
});
