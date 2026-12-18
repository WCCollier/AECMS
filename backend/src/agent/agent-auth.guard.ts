import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { AgentEndpoint } from './agent-capabilities';
import { AgentRateLimiter } from './agent-rate-limiter';
import { AgentTokensService } from './agent-tokens.service';

const limiter = new AgentRateLimiter();

/** The endpoint a request is for, from its URL path. */
export function endpointForPath(path: string): AgentEndpoint | null {
  if (path === '/mcp/customer' || path.startsWith('/mcp/customer/')) return 'customer';
  if (path === '/mcp/backstage' || path.startsWith('/mcp/backstage/')) return 'backstage';
  return null;
}

/** Authenticates `Authorization: Bearer <agent token>` and sets `req.user` to the agent principal. */
@Injectable()
export class AgentAuthGuard implements CanActivate {
  constructor(private tokens: AgentTokensService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const endpoint = endpointForPath(req.path ?? req.url ?? '');
    const header: string = req.headers?.authorization ?? '';
    const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const principal = endpoint && presented ? await this.tokens.authenticate(presented, endpoint) : null;
    if (!principal) throw new UnauthorizedException('Invalid or expired agent token');
    if (!limiter.allow(principal.agent_token_id)) {
      throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    req.user = principal;
    return true;
  }
}
