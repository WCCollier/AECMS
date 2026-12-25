import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UsersClient } from '@/app/admin/users/UsersClient';

const mockGet = jest.fn();
const mockPatch = jest.fn();
const mockPost = jest.fn();
jest.mock('@/lib/adminApi', () => ({
  __esModule: true,
  default: {
    get: (...a: unknown[]) => mockGet(...a),
    patch: (...a: unknown[]) => mockPatch(...a),
    post: (...a: unknown[]) => mockPost(...a),
    delete: jest.fn(),
  },
}));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, href }: any) => <a href={href}>{children}</a> }));

const row = (over: Record<string, unknown>) => ({
  username: null, first_name: null, last_name: null, role: 'admin', email_verified: true,
  created_at: '2026-01-01T00:00:00Z', ...over,
});

const users = [
  row({ id: 'me', email: 'me@x.com', role: 'owner', totp_enabled: true, mfa_exempt: false, has_backstage_access: true }),
  row({ id: 'enrolled', email: 'enrolled@x.com', totp_enabled: true, mfa_exempt: false, has_backstage_access: true }),
  row({ id: 'pending', email: 'pending@x.com', totp_enabled: false, mfa_exempt: false, has_backstage_access: true }),
  row({ id: 'exempt', email: 'exempt@x.com', totp_enabled: false, mfa_exempt: true, has_backstage_access: true }),
  row({ id: 'plain', email: 'plain@x.com', role: 'member', totp_enabled: false, mfa_exempt: false, has_backstage_access: false }),
];

function setup(caps: string[]) {
  sessionStorage.setItem('admin_user', JSON.stringify({ id: 'me' }));
  mockGet.mockImplementation(async (url: string) => {
    if (url.startsWith('/capabilities/users/')) return { data: caps.map((name) => ({ name })) };
    if (url === '/roles') return { data: [{ name: 'owner', label: 'Owner', protection: 'full' }, { name: 'admin', label: 'Admin', protection: 'none' }, { name: 'member', label: 'Member', protection: 'none' }] };
    return { data: { data: users, total: users.length, page: 1, limit: 20, pages: 1 } };
  });
  mockPatch.mockResolvedValue({ data: {} });
  mockPost.mockResolvedValue({ data: {} });
}

const rowFor = (email: string) => screen.getByText(email).closest('tr') as HTMLElement;

describe('UsersClient — two-factor management', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  it('hides the Two-factor column without user.manage_mfa', async () => {
    setup(['user.assign_role']);
    render(<UsersClient />);
    await screen.findByText('enrolled@x.com');
    expect(screen.queryByText('Two-factor')).not.toBeInTheDocument();
    expect(screen.queryByText('Reset 2FA')).not.toBeInTheDocument();
  });

  it('shows status badges and toggles for backstage users only', async () => {
    setup(['user.manage_mfa']);
    render(<UsersClient />);
    await screen.findByText('enrolled@x.com');
    await waitFor(() => expect(screen.getByText('Two-factor')).toBeInTheDocument());

    expect(within(rowFor('enrolled@x.com')).getByText('Enrolled')).toBeInTheDocument();
    expect(within(rowFor('pending@x.com')).getByText('Required — not set up')).toBeInTheDocument();
    expect(within(rowFor('exempt@x.com')).getByText('Exempt')).toBeInTheDocument();

    const toggle = (email: string) => within(rowFor(email)).queryByRole('checkbox', { name: /require two-factor sign-in/i }) as HTMLInputElement | null;
    expect(toggle('pending@x.com')?.checked).toBe(true);
    expect(toggle('exempt@x.com')?.checked).toBe(false);
    expect(toggle('plain@x.com')).toBeNull();
  });

  it('disables the toggle on self and Owner rows', async () => {
    setup(['user.manage_mfa']);
    render(<UsersClient />);
    await screen.findByText('enrolled@x.com');
    await waitFor(() => expect(screen.getByText('Two-factor')).toBeInTheDocument());
    const own = within(rowFor('me@x.com')).getByRole('checkbox', { name: /require two-factor sign-in/i });
    expect(own).toBeDisabled();
    expect(within(rowFor('me@x.com')).queryByText('Reset 2FA')).not.toBeInTheDocument();
  });

  it('confirms before exempting, then PATCHes mfa-exempt', async () => {
    setup(['user.manage_mfa']);
    render(<UsersClient />);
    await screen.findByText('pending@x.com');
    await waitFor(() => expect(screen.getByText('Two-factor')).toBeInTheDocument());

    await userEvent.click(within(rowFor('pending@x.com')).getByRole('checkbox', { name: /require two-factor sign-in/i }));
    expect(screen.getByText(/They will be able to sign in to backstage with a/i)).toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Exempt' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/users/pending/mfa-exempt', { exempt: true }));
  });

  it('re-requires two-factor without a confirmation', async () => {
    setup(['user.manage_mfa']);
    render(<UsersClient />);
    await screen.findByText('exempt@x.com');
    await waitFor(() => expect(screen.getByText('Two-factor')).toBeInTheDocument());
    await userEvent.click(within(rowFor('exempt@x.com')).getByRole('checkbox', { name: /require two-factor sign-in/i }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/users/exempt/mfa-exempt', { exempt: false }));
  });

  it('resets 2FA with the actor’s authenticator code', async () => {
    setup(['user.manage_mfa']);
    render(<UsersClient />);
    await screen.findByText('enrolled@x.com');
    await waitFor(() => expect(screen.getByText('Two-factor')).toBeInTheDocument());

    expect(within(rowFor('pending@x.com')).queryByText('Reset 2FA')).not.toBeInTheDocument();
    await userEvent.click(within(rowFor('enrolled@x.com')).getByText('Reset 2FA'));

    const submit = screen.getAllByRole('button', { name: 'Reset 2FA' }).pop()!;
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/authenticator code/i), '123456');
    await userEvent.click(submit);
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/users/enrolled/reset-2fa', { totp_code: '123456' }));
  });

  it('shows the server error in the reset dialog', async () => {
    setup(['user.manage_mfa']);
    mockPost.mockRejectedValue({ response: { data: { message: 'Invalid authenticator code' } } });
    render(<UsersClient />);
    await screen.findByText('enrolled@x.com');
    await waitFor(() => expect(screen.getByText('Two-factor')).toBeInTheDocument());
    await userEvent.click(within(rowFor('enrolled@x.com')).getByText('Reset 2FA'));
    await userEvent.type(screen.getByLabelText(/authenticator code/i), '000000');
    await userEvent.click(screen.getAllByRole('button', { name: 'Reset 2FA' }).pop()!);
    expect(await screen.findByText('Invalid authenticator code')).toBeInTheDocument();
  });
});
