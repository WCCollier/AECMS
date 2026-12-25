import { Injectable, CanActivate, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth.service';
import { TokenPayload } from '../interfaces/auth-response.interface';

/**
 * Guards the 2FA enrollment endpoints. Accepts a Bearer JWT that is either:
 *  (a) a `setup_2fa` token from /auth/admin/login (user not yet enrolled), or
 *  (b) a normal backstage access token (an MFA-exempt user enrolling voluntarily).
 * Everything else (pre_2fa, customer tokens, expired/invalid tokens) is rejected.
 * The normal JwtStrategy deliberately rejects scoped tokens, so this guard verifies itself.
 */
@Injectable()
export class SetupTokenGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    const match = header?.match(/^Bearer (.+)$/i);
    if (!match) throw new UnauthorizedException();

    const secret = this.configService.get<string>('jwt.secret');
    if (!secret) throw new Error('JWT secret not configured');

    let payload: TokenPayload;
    try {
      payload = this.jwtService.verify<TokenPayload>(match[1], { secret });
    } catch {
      throw new UnauthorizedException();
    }

    const isSetup = payload.scope === 'setup_2fa';
    const isBackstage = !payload.scope && payload.session_type === 'backstage';
    if (!isSetup && !isBackstage) throw new UnauthorizedException();

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.deleted_at) throw new UnauthorizedException();
    if (!(await this.authService.hasBackstageAccess(user.id, user.role_name))) {
      throw new UnauthorizedException();
    }
    // A setup token is only for users who still need to enroll
    if (isSetup && user.totp_enabled) throw new UnauthorizedException();
    // A backstage access token must belong to a session JwtStrategy would accept
    if (isBackstage && !user.totp_enabled && !user.mfa_exempt) throw new UnauthorizedException();

    req.user = {
      id: user.id,
      email: user.email,
      role: user.role_name,
      fromSetupToken: isSetup,
    };
    return true;
  }
}
