export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
    role: string;
    emailVerified?: boolean;
  };
}

export interface AdminLoginResponse {
  requiresTwoFactor: boolean;
  twoFactorSetupRequired?: boolean;
  preAuthToken?: string;
  /** 15-minute token usable only on the 2FA enrollment endpoints */
  setupToken?: string;
  accessToken?: string;
  refreshToken?: string;
  user?: AuthResponse['user'];
}

export interface TokenPayload {
  sub: string;
  email: string;
  role: string;
  jti?: string;
  scope?: string;         // 'pre_2fa' (TOTP challenge) or 'setup_2fa' (enrollment); scoped tokens never authenticate normal routes
  session_type?: 'customer' | 'backstage';
}
