import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Post, Req, UseGuards,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BackstageGuard } from '../auth/guards/backstage.guard';
import { CapabilityGuard } from '../capabilities/guards/capability.guard';
import { RequiresCapability } from '../capabilities/decorators/requires-capability.decorator';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { AGENT_ALLOWED_CAPABILITIES, AgentEndpoint } from './agent-capabilities';
import { AgentRateLimiter } from './agent-rate-limiter';
import { AgentTokensService } from './agent-tokens.service';

/** Wrong-password / wrong-code guessing: 10 attempts per 15 minutes per user. */
const stepUpLimiter = new AgentRateLimiter(10, 15 * 60_000);

interface CreateBody {
  name: string;
  capabilities: string[];
  expires_in_days: number;
  /** Customer connection: the user's password. */
  password?: string;
  /** Backstage connection: a fresh authenticator code. */
  totp_code?: string;
}

/**
 * Where the owner creates and revokes bot tokens. Customer tokens need a
 * customer session plus the password again; backstage tokens need a backstage
 * session, the agent.token.manage capability and a fresh authenticator code.
 * A bot token can never reach these routes: they accept only login sessions.
 */
@Controller('agent-tokens')
export class AgentTokensController {
  constructor(
    private tokens: AgentTokensService,
    private auth: AuthService,
    private caps: CapabilitiesService,
  ) {}

  /** What each connection could be allowed to do, for the screens. */
  @Get('options')
  @UseGuards(JwtAuthGuard)
  async options(@Req() req: any) {
    const endpoint = this.endpointOf(req);
    if (endpoint === 'backstage' && !(await this.caps.can(req.user, 'agent.token.manage'))) {
      throw new HttpException('Not allowed', HttpStatus.FORBIDDEN);
    }
    const holdable = [];
    for (const c of AGENT_ALLOWED_CAPABILITIES[endpoint]) if (await this.caps.can(req.user, c)) holdable.push(c);
    return { endpoint, capabilities: holdable };
  }

  @Get('customer')
  @UseGuards(JwtAuthGuard)
  listCustomer(@Req() req: any) {
    this.requireSession(req, 'customer');
    return this.tokens.list(req.user.id, 'customer');
  }

  @Post('customer')
  @UseGuards(JwtAuthGuard)
  async createCustomer(@Req() req: any, @Body() body: CreateBody) {
    this.requireSession(req, 'customer');
    this.limit(req.user.id);
    await this.auth.assertPassword(req.user.id, body.password ?? '');
    return this.tokens.create(req.user.id, 'customer', await this.heldOnly(req.user, body));
  }

  @Delete('customer/:id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(204)
  async revokeCustomer(@Req() req: any, @Param('id') id: string) {
    this.requireSession(req, 'customer');
    await this.tokens.revoke(req.user.id, 'customer', id);
  }

  @Get('backstage')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('agent.token.manage')
  listBackstage(@Req() req: any) {
    return this.tokens.list(req.user.id, 'backstage');
  }

  @Post('backstage')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('agent.token.manage')
  async createBackstage(@Req() req: any, @Body() body: CreateBody) {
    this.limit(req.user.id);
    await this.auth.assertTotp(req.user.id, body.totp_code ?? '');
    return this.tokens.create(req.user.id, 'backstage', await this.heldOnly(req.user, body));
  }

  @Delete('backstage/:id')
  @UseGuards(JwtAuthGuard, BackstageGuard, CapabilityGuard)
  @RequiresCapability('agent.token.manage')
  @HttpCode(204)
  async revokeBackstage(@Req() req: any, @Param('id') id: string) {
    await this.tokens.revoke(req.user.id, 'backstage', id);
  }

  private endpointOf(req: any): AgentEndpoint {
    return req.user?.session_type === 'backstage' ? 'backstage' : 'customer';
  }

  private requireSession(req: any, endpoint: AgentEndpoint) {
    if (this.endpointOf(req) !== endpoint) {
      throw new HttpException(`A ${endpoint} session is required`, HttpStatus.FORBIDDEN);
    }
  }

  private limit(userId: string) {
    if (!stepUpLimiter.allow(userId)) {
      throw new HttpException('Too many attempts. Try again in a few minutes.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** A token may hold only what its creator holds today. */
  private async heldOnly(user: any, body: CreateBody) {
    if (!Array.isArray(body.capabilities)) throw new BadRequestException('capabilities must be a list');
    const held: string[] = [];
    for (const c of body.capabilities) if (await this.caps.can(user, c)) held.push(c);
    return { name: body.name, capabilities: held, expires_in_days: Number(body.expires_in_days) };
  }
}
