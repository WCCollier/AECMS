import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { AgentEndpoint, clampAgentCapabilities } from './agent-capabilities';

export const AGENT_TOKEN_PREFIX = 'aecms_agent_';
const MAX_DAYS = 365;
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60_000;

/** Who an agent request is. `req.user` for MCP requests; satisfies Principal. */
export interface AgentPrincipal {
  id: string;
  session_type: AgentEndpoint;
  agent_token_id: string;
  /** The token's capabilities, already clamped to the current ceiling. */
  agent_caps: string[];
}

export const hashAgentToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

@Injectable()
export class AgentTokensService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditLogService,
  ) {}

  /** Returns the token itself exactly once; only its hash is stored. */
  async create(
    userId: string,
    endpoint: AgentEndpoint,
    input: { name: string; capabilities: string[]; expires_in_days: number },
  ) {
    const name = input.name?.trim();
    if (!name) throw new BadRequestException('A name is required');
    const days = Math.floor(input.expires_in_days);
    if (!(days >= 1 && days <= MAX_DAYS)) throw new BadRequestException(`Expiry must be 1 to ${MAX_DAYS} days`);
    const capabilities = clampAgentCapabilities(endpoint, input.capabilities);
    if (capabilities.length === 0) throw new BadRequestException('Choose at least one allowed capability');

    const token = AGENT_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const row = await this.prisma.agentToken.create({
      data: {
        user_id: userId,
        name,
        endpoint,
        capabilities,
        token_hash: hashAgentToken(token),
        expires_at: new Date(Date.now() + days * 86_400_000),
      },
    });
    await this.audit.log({
      event_type: 'agent_token.created',
      user_id: userId,
      resource_type: 'agent_token',
      resource_id: row.id,
      metadata: { endpoint, name, capabilities, expires_at: row.expires_at },
    });
    return { token, ...this.describe(row) };
  }

  async list(userId: string, endpoint: AgentEndpoint) {
    const rows = await this.prisma.agentToken.findMany({
      where: { user_id: userId, endpoint },
      orderBy: { created_at: 'desc' },
    });
    return rows.map((r) => this.describe(r));
  }

  async revoke(userId: string, endpoint: AgentEndpoint, id: string) {
    const row = await this.prisma.agentToken.findFirst({ where: { id, user_id: userId, endpoint } });
    if (!row) throw new NotFoundException('Token not found');
    if (!row.revoked_at) {
      await this.prisma.agentToken.update({ where: { id }, data: { revoked_at: new Date() } });
      await this.audit.log({
        event_type: 'agent_token.revoked',
        user_id: userId,
        resource_type: 'agent_token',
        resource_id: id,
        metadata: { endpoint, name: row.name },
      });
    }
  }

  /** The principal for a presented token on this endpoint, or null. */
  async authenticate(presented: string, endpoint: AgentEndpoint): Promise<AgentPrincipal | null> {
    if (!presented.startsWith(AGENT_TOKEN_PREFIX)) return null;
    const row = await this.prisma.agentToken.findUnique({ where: { token_hash: hashAgentToken(presented) } });
    if (!row || row.endpoint !== endpoint || row.revoked_at || row.expires_at <= new Date()) return null;

    const user = await this.prisma.user.findFirst({ where: { id: row.user_id, deleted_at: null }, select: { id: true } });
    if (!user) return null;

    if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > LAST_USED_WRITE_INTERVAL_MS) {
      await this.prisma.agentToken.update({ where: { id: row.id }, data: { last_used_at: new Date() } }).catch(() => undefined);
    }
    return {
      id: row.user_id,
      session_type: endpoint,
      agent_token_id: row.id,
      agent_caps: clampAgentCapabilities(endpoint, row.capabilities),
    };
  }

  private describe(row: { id: string; name: string; endpoint: string; capabilities: string[]; expires_at: Date; last_used_at: Date | null; created_at: Date; revoked_at: Date | null }) {
    return {
      id: row.id,
      name: row.name,
      endpoint: row.endpoint,
      capabilities: row.capabilities,
      expires_at: row.expires_at,
      last_used_at: row.last_used_at,
      created_at: row.created_at,
      revoked_at: row.revoked_at,
    };
  }
}
