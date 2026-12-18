import { BadRequestException, HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AGENT_ALLOWED_CAPABILITIES, clampAgentCapabilities } from './agent-capabilities';
import { AgentAuthGuard, endpointForPath } from './agent-auth.guard';
import { AgentRateLimiter } from './agent-rate-limiter';
import { AgentTokensService, hashAgentToken } from './agent-tokens.service';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { CAPABILITY_DEFINITIONS } from '../capabilities/capability-definitions';

/** A tiny in-memory stand-in for the agentToken table. */
function fakePrisma() {
  const rows: any[] = [];
  return {
    rows,
    agentToken: {
      create: async ({ data }: any) => { const r = { id: `t${rows.length + 1}`, last_used_at: null, created_at: new Date(), revoked_at: null, ...data }; rows.push(r); return r; },
      findUnique: async ({ where }: any) => rows.find((r) => r.token_hash === where.token_hash) ?? null,
      findFirst: async ({ where }: any) => rows.find((r) => r.id === where.id && r.user_id === where.user_id && r.endpoint === where.endpoint) ?? null,
      findMany: async ({ where }: any) => rows.filter((r) => r.user_id === where.user_id && r.endpoint === where.endpoint),
      update: async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'owner' }) },
  };
}

describe('agent capability ceiling', () => {
  it('only lists capabilities that exist, on the right side of the login split', () => {
    const defs = new Map(CAPABILITY_DEFINITIONS.map((c) => [c.name, c.scope]));
    for (const [endpoint, names] of Object.entries(AGENT_ALLOWED_CAPABILITIES)) {
      for (const n of names) expect(defs.get(n)).toBe(endpoint === 'customer' ? 'customer' : 'backstage');
    }
  });

  it('never allows publishing, deleting, moderating, users, orders or settings', () => {
    const all = [...AGENT_ALLOWED_CAPABILITIES.customer, ...AGENT_ALLOWED_CAPABILITIES.backstage];
    expect(all.filter((n) => /publish|delete|moderate|comment\.edit\.any|^user\.|^order\.|^system\.|^role\.|\.configure|account\./.test(n))).toEqual([]);
  });

  it('drops anything outside the list', () => {
    expect(clampAgentCapabilities('backstage', ['article.create', 'article.publish', 'article.delete.any', 'article.create'])).toEqual(['article.create']);
    expect(clampAgentCapabilities('customer', ['article.create'])).toEqual([]);
  });
});

describe('AgentTokensService', () => {
  const audit = { log: jest.fn() };
  let prisma: ReturnType<typeof fakePrisma>;
  let service: AgentTokensService;
  beforeEach(() => { prisma = fakePrisma(); service = new AgentTokensService(prisma as any, audit as any); audit.log.mockClear(); });

  const make = (over: any = {}) => service.create('owner', 'backstage', { name: 'Grok', capabilities: ['article.create', 'article.publish'], expires_in_days: 30, ...over });

  it('shows the token once and stores only its hash and the clamped capabilities', async () => {
    const created = await make();
    expect(created.token.startsWith('aecms_agent_')).toBe(true);
    expect(prisma.rows[0].token_hash).toBe(hashAgentToken(created.token));
    expect(JSON.stringify(prisma.rows[0])).not.toContain(created.token);
    expect(created.capabilities).toEqual(['article.create']);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'agent_token.created' }));
  });

  it('rejects a bad name, expiry, or no allowed capability', async () => {
    await expect(make({ name: ' ' })).rejects.toThrow(BadRequestException);
    await expect(make({ expires_in_days: 0 })).rejects.toThrow(BadRequestException);
    await expect(make({ expires_in_days: 4000 })).rejects.toThrow(BadRequestException);
    await expect(make({ capabilities: ['article.publish'] })).rejects.toThrow(BadRequestException);
  });

  it('authenticates on its own endpoint only', async () => {
    const { token } = await make();
    expect(await service.authenticate(token, 'backstage')).toMatchObject({ id: 'owner', session_type: 'backstage', agent_caps: ['article.create'] });
    expect(await service.authenticate(token, 'customer')).toBeNull();
    expect(await service.authenticate('aecms_agent_wrong', 'backstage')).toBeNull();
    expect(await service.authenticate('not-ours', 'backstage')).toBeNull();
  });

  it('refuses expired, revoked, and deleted-user tokens', async () => {
    const { token, id } = await make();
    prisma.rows[0].expires_at = new Date(Date.now() - 1000);
    expect(await service.authenticate(token, 'backstage')).toBeNull();
    prisma.rows[0].expires_at = new Date(Date.now() + 1e6);
    prisma.user.findFirst.mockResolvedValueOnce(null);
    expect(await service.authenticate(token, 'backstage')).toBeNull();
    await service.revoke('owner', 'backstage', id);
    expect(await service.authenticate(token, 'backstage')).toBeNull();
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'agent_token.revoked' }));
  });

  it('applies a tightened ceiling to existing tokens', async () => {
    const { token } = await make();
    prisma.rows[0].capabilities = ['article.create', 'article.publish', 'article.delete.any'];
    expect((await service.authenticate(token, 'backstage'))!.agent_caps).toEqual(['article.create']);
  });

  it('revokes only the owner\'s own token', async () => {
    const { id } = await make();
    await expect(service.revoke('someone-else', 'backstage', id)).rejects.toThrow(NotFoundException);
  });
});

describe('agent permissions are the intersection with the user', () => {
  const caps = new CapabilitiesService({} as any);
  const principal = { id: 'owner', session_type: 'backstage' as const, agent_caps: ['article.create'] };

  it('refuses what the token lacks even if the user has it', async () => {
    jest.spyOn(caps, 'userHasCapability').mockResolvedValue(true);
    expect(await caps.can(principal, 'article.create')).toBe(true);
    expect(await caps.can(principal, 'article.publish')).toBe(false);
    expect(await caps.can({ id: 'owner', session_type: 'backstage' }, 'article.publish')).toBe(true);
  });

  it('refuses what the user lacks even if the token has it', async () => {
    jest.spyOn(caps, 'userHasCapability').mockResolvedValue(false);
    expect(await caps.can(principal, 'article.create')).toBe(false);
  });
});

describe('rate limiter and guard', () => {
  it('limits per key within a window, then resets', () => {
    let t = 0;
    const l = new AgentRateLimiter(2, 1000, () => t);
    expect([l.allow('a'), l.allow('a'), l.allow('a'), l.allow('b')]).toEqual([true, true, false, true]);
    t = 1500;
    expect(l.allow('a')).toBe(true);
  });

  it('maps paths to endpoints', () => {
    expect(endpointForPath('/mcp/customer')).toBe('customer');
    expect(endpointForPath('/mcp/backstage/')).toBe('backstage');
    expect(endpointForPath('/mcp/other')).toBeNull();
    expect(endpointForPath('/mcp/customerx')).toBeNull();
  });

  const ctx = (path: string, authorization?: string) => {
    const req: any = { path, headers: authorization ? { authorization } : {} };
    return { req, context: { switchToHttp: () => ({ getRequest: () => req }) } as any };
  };

  it('sets req.user for a good token and rejects otherwise', async () => {
    const principal = { id: 'owner', session_type: 'customer', agent_token_id: 'g1', agent_caps: [] };
    const tokens = { authenticate: jest.fn(async (t: string) => (t === 'aecms_agent_ok' ? principal : null)) };
    const guard = new AgentAuthGuard(tokens as any);
    const good = ctx('/mcp/customer', 'Bearer aecms_agent_ok');
    expect(await guard.canActivate(good.context)).toBe(true);
    expect(good.req.user).toBe(principal);
    await expect(guard.canActivate(ctx('/mcp/customer').context)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx('/mcp/customer', 'Bearer bad').context)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx('/elsewhere', 'Bearer aecms_agent_ok').context)).rejects.toThrow(UnauthorizedException);
  });

  it('answers 429 past the limit', async () => {
    const principal = { id: 'owner', session_type: 'customer', agent_token_id: 'busy', agent_caps: [] };
    const guard = new AgentAuthGuard({ authenticate: async () => principal } as any);
    let err: any;
    for (let i = 0; i < 61; i++) {
      try { await guard.canActivate(ctx('/mcp/customer', 'Bearer aecms_agent_x').context); } catch (e) { err = e; }
    }
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
  });
});
