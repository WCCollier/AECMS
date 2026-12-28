import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LoginPageClient } from '@/app/auth/login/LoginPageClient';
import { RegisterPageClient } from '@/app/auth/register/RegisterPageClient';
import { VerifyEmailPageClient } from '@/app/auth/verify-email/VerifyEmailPageClient';
import { RETURN_KEY, setReturnPath } from '@/lib/returnPath';
import api from '@/lib/api';

const push = jest.fn();
const params = new Map<string, string>();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => ({ get: (k: string) => params.get(k) ?? null }),
}));
jest.mock('@marsidev/react-turnstile', () => ({ Turnstile: () => null }));

const login = jest.fn();
const register = jest.fn();
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ login, register }) }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
  getErrorMessage: (e: any) => e?.message ?? 'error',
}));
const mockApi = api as jest.Mocked<typeof api>;

beforeEach(() => {
  jest.clearAllMocks();
  params.clear();
  localStorage.clear();
  login.mockResolvedValue(undefined);
  register.mockResolvedValue(undefined);
  (global as any).fetch = jest.fn().mockResolvedValue({ json: async () => ({ turnstile_site_key: null }) });
});

const fill = (container: HTMLElement, values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) {
    fireEvent.change(container.querySelector(`input[name="${name}"]`)!, { target: { name, value } });
  }
};

describe('login', () => {
  const submit = async (c: HTMLElement) => {
    fill(c, { email: 'a@b.test', password: 'Passw0rd!x' });
    fireEvent.submit(c.querySelector('form')!);
    await waitFor(() => expect(push).toHaveBeenCalled());
  };

  it('uses a valid ?from and clears the stored return key', async () => {
    params.set('from', '/account/reading-list');
    setReturnPath('/recommendations');
    const { container } = render(<LoginPageClient />);
    await submit(container);
    expect(push).toHaveBeenCalledWith('/account/reading-list');
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
  });

  it('falls back to the stored path, then clears it so the next login goes home', async () => {
    setReturnPath('/recommendations');
    const first = render(<LoginPageClient />);
    await submit(first.container);
    expect(push).toHaveBeenLastCalledWith('/recommendations');
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
    first.unmount();
    push.mockClear();
    const second = render(<LoginPageClient />);
    await submit(second.container);
    expect(push).toHaveBeenLastCalledWith('/');
  });

  it('refuses an open-redirect ?from', async () => {
    params.set('from', 'https://evil.test/x');
    const { container } = render(<LoginPageClient />);
    await submit(container);
    expect(push).toHaveBeenCalledWith('/');
  });

  it('carries a safe ?from on the register link', () => {
    params.set('from', '/recommendations');
    render(<LoginPageClient />);
    expect(screen.getByRole('link', { name: /sign up|register|create/i }).getAttribute('href')).toBe('/auth/register?from=%2Frecommendations');
  });
});

describe('register', () => {
  const submit = async (c: HTMLElement) => {
    fill(c, { email: 'a@b.test', username: 'abc', password: 'Passw0rd!xyz', confirmPassword: 'Passw0rd!xyz' });
    fireEvent.submit(c.querySelector('form')!);
    await waitFor(() => expect(register).toHaveBeenCalled());
  };

  it('without ?from keeps today\'s behaviour: redirect home, nothing stored', async () => {
    const { container } = render(<RegisterPageClient />);
    await submit(container);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/'));
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
  });

  it('with ?from stores the path, stays put and shows the check-your-email state', async () => {
    params.set('from', '/recommendations');
    const { container } = render(<RegisterPageClient />);
    await submit(container);
    await screen.findByText(/we sent a verification link/i);
    expect(push).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(RETURN_KEY)!).path).toBe('/recommendations');
  });

  it('stores nothing for an unsafe ?from', async () => {
    params.set('from', '//evil.test');
    const { container } = render(<RegisterPageClient />);
    await submit(container);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/'));
    expect(localStorage.getItem(RETURN_KEY)).toBeNull();
  });
});

describe('verify-email', () => {
  it('approval_pending shows the approval copy and a plain login link', async () => {
    params.set('token', 't');
    setReturnPath('/recommendations');
    mockApi.get.mockResolvedValueOnce({ data: { approval_pending: true } });
    render(<VerifyEmailPageClient />);
    await screen.findByText(/awaiting approval/i);
    expect(screen.getByRole('link', { name: /sign in|log in|login/i }).getAttribute('href')).toBe('/auth/login');
  });

  it('otherwise links to login with the stored path', async () => {
    params.set('token', 't');
    setReturnPath('/recommendations');
    mockApi.get.mockResolvedValueOnce({ data: { message: 'ok' } });
    render(<VerifyEmailPageClient />);
    await waitFor(() => expect(screen.getByRole('link', { name: /sign in|log in|login/i }).getAttribute('href')).toBe('/auth/login?from=%2Frecommendations'));
  });
});
