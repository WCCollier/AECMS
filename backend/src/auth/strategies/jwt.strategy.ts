import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from '../auth.service';
import { TokenPayload } from '../interfaces/auth-response.interface';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private configService: ConfigService,
    private authService: AuthService,
  ) {
    const jwtSecret = configService.get<string>('jwt.secret');
    if (!jwtSecret) {
      throw new Error('JWT secret not configured');
    }

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtSecret,
    });
  }

  async validate(payload: TokenPayload) {
    // Scoped tokens (pre_2fa, setup_2fa) are single-purpose and never authenticate routes
    if (payload.scope) {
      throw new UnauthorizedException();
    }

    const user = await this.authService.validateUser(payload.sub);

    if (!user) {
      throw new UnauthorizedException();
    }

    // A backstage session needs 2FA (enrolled users short-circuit) or an Owner
    // exemption, and the user must still have backstage access.
    if (payload.session_type === 'backstage' && !user.totp_enabled) {
      if (!user.mfa_exempt || !(await this.authService.hasBackstageAccess(user.id, user.role_name))) {
        throw new UnauthorizedException();
      }
    }

    return {
      id: user.id,
      email: user.email,
      role: user.role_name,
      firstName: user.first_name || undefined,
      lastName: user.last_name || undefined,
      session_type: payload.session_type ?? 'customer',
    };
  }
}
