import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios from 'axios';
import { SetupTwoFactorClient } from '@/app/admin/login/setup/SetupTwoFactorClient';

const mockPush = jest.fn();
const mockReplace = jest.fn();
// Stable router identity, like Next's real one (the component's effect depends on it)
const mockRouter = { push: mockPush, replace: mockReplace };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));
jest.mock('react-qr-code', () => ({ __esModule: true, default: () => <div data-testid="qr" /> }));

const mockSetAccess = jest.fn();
const mockSetRefresh = jest.fn();
jest.mock('@/lib/api', () => ({
  getErrorMessage: (e: any) => e?.message ?? 'error',
  setAdminAccessToken: (...a: unknown[]) => mockSetAccess(...a),
  setAdminRefreshToken: (...a: unknown[]) => mockSetRefresh(...a),
}));

const mockPost = jest.fn();
jest.mock('axios', () => ({ __esModule: true, default: { create: () => ({ post: (...a: unknown[]) => mockPost(...a) }) } }));
void axios;

describe('SetupTwoFactorClient', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('redirects to login when there is no token at all', async () => {
    render(<SetupTwoFactorClient />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin/login'));
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('uses the setup token as the bearer for /auth/2fa/setup', async () => {
    sessionStorage.setItem('admin_setup_token', 'setup-jwt');
    localStorage.setItem('admin_access_token', 'stale-access');
    mockPost.mockResolvedValue({ data: { secret: 'ABC', otpauthUrl: 'otpauth://x' } });
    render(<SetupTwoFactorClient />);
    await waitFor(() => expect(screen.getByTestId('qr')).toBeInTheDocument());
    expect(mockPost).toHaveBeenCalledWith('/auth/2fa/setup', undefined, {
      headers: { Authorization: 'Bearer setup-jwt' },
    });
  });

  it('falls back to the backstage access token for voluntary enrollment', async () => {
    localStorage.setItem('admin_access_token', 'backstage-access');
    mockPost.mockResolvedValue({ data: { secret: 'ABC', otpauthUrl: 'otpauth://x' } });
    render(<SetupTwoFactorClient />);
    await waitFor(() => expect(screen.getByTestId('qr')).toBeInTheDocument());
    expect(mockPost).toHaveBeenCalledWith('/auth/2fa/setup', undefined, {
      headers: { Authorization: 'Bearer backstage-access' },
    });
  });

  it('on enable success clears the setup token and stores the returned session', async () => {
    sessionStorage.setItem('admin_setup_token', 'setup-jwt');
    mockPost
      .mockResolvedValueOnce({ data: { secret: 'ABC', otpauthUrl: 'otpauth://x' } })
      .mockResolvedValueOnce({ data: { accessToken: 'new-a', refreshToken: 'new-r', user: { id: 'u1', email: 'a@x' } } });
    render(<SetupTwoFactorClient />);
    await waitFor(() => expect(screen.getByTestId('qr')).toBeInTheDocument());

    const inputs = screen.getAllByRole('textbox');
    for (let i = 0; i < 6; i++) await userEvent.type(inputs[i], String(i + 1));
    await userEvent.click(screen.getByRole('button', { name: /enable two-factor/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin'));
    expect(mockPost).toHaveBeenLastCalledWith('/auth/2fa/enable', { code: '123456' }, {
      headers: { Authorization: 'Bearer setup-jwt' },
    });
    expect(sessionStorage.getItem('admin_setup_token')).toBeNull();
    expect(mockSetAccess).toHaveBeenCalledWith('new-a');
    expect(mockSetRefresh).toHaveBeenCalledWith('new-r');
    expect(JSON.parse(sessionStorage.getItem('admin_user')!)).toEqual({ id: 'u1', email: 'a@x' });
  });

  it('sends the user back to login when the setup token has expired', async () => {
    sessionStorage.setItem('admin_setup_token', 'old');
    mockPost.mockRejectedValue({ response: { status: 401 }, message: 'Unauthorized' });
    render(<SetupTwoFactorClient />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin/login?error=session_expired'));
    expect(sessionStorage.getItem('admin_setup_token')).toBeNull();
  });
});
