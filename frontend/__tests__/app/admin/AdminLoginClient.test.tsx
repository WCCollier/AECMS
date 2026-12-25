import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AdminLoginClient } from '@/app/admin/login/AdminLoginClient';
import api from '@/lib/api';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn() }) }));

const mockSetAccess = jest.fn();
const mockSetRefresh = jest.fn();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { post: jest.fn() },
  getErrorMessage: (e: any) => e?.message ?? 'error',
  setAdminAccessToken: (...a: unknown[]) => mockSetAccess(...a),
  setAdminRefreshToken: (...a: unknown[]) => mockSetRefresh(...a),
}));

const mockApi = api as jest.Mocked<typeof api>;

async function signIn() {
  render(<AdminLoginClient />);
  await userEvent.type(screen.getByPlaceholderText('admin@example.com'), 'staff@example.com');
  await userEvent.type(screen.getByPlaceholderText('••••••••'), 'Password1!');
  await userEvent.click(screen.getByRole('button', { name: /sign in/i }));
}

describe('AdminLoginClient', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('stores only the setup token when 2FA enrollment is required, and goes to setup', async () => {
    mockApi.post.mockResolvedValue({
      data: { requiresTwoFactor: false, twoFactorSetupRequired: true, setupToken: 'setup-jwt', user: { id: 'u1' } },
    });
    await signIn();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/login/setup'));
    expect(sessionStorage.getItem('admin_setup_token')).toBe('setup-jwt');
    expect(mockSetAccess).not.toHaveBeenCalled();
    expect(mockSetRefresh).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('admin_user')).toBeNull();
  });

  it('sends enrolled users to the TOTP challenge', async () => {
    mockApi.post.mockResolvedValue({ data: { requiresTwoFactor: true, preAuthToken: 'pre' } });
    await signIn();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/login/2fa'));
    expect(sessionStorage.getItem('admin_pre_auth_token')).toBe('pre');
  });

  it('opens a full session straight away for exempt users', async () => {
    mockApi.post.mockResolvedValue({
      data: { requiresTwoFactor: false, accessToken: 'a', refreshToken: 'r', user: { id: 'u1' } },
    });
    await signIn();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin'));
    expect(mockSetAccess).toHaveBeenCalledWith('a');
    expect(mockSetRefresh).toHaveBeenCalledWith('r');
    expect(sessionStorage.getItem('admin_setup_token')).toBeNull();
  });
});
