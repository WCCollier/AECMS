import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { DeviceLinkMethodsAdmin } from '@/components/digital/DeviceLinkMethodsAdmin';
import adminApi from '@/lib/adminApi';

jest.mock('@/lib/adminApi', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));

const row = (over: Record<string, unknown>) => ({
  readerId: 'x',
  label: 'X',
  verified: false,
  verifiedAt: null,
  resetAt: null,
  yes: 0,
  no: 0,
  noLast30Days: 0,
  pending: 0,
  ...over,
});
const overview = {
  methods: [
    row({ readerId: 'kobo', label: 'Kobo', verified: true, verifiedAt: new Date().toISOString(), yes: 2, no: 1 }),
    row({ readerId: 'boox', label: 'Boox', no: 3, noLast30Days: 3, pending: 1 }),
  ],
  history: [
    { readerId: 'boox', answer: 'no', via: 'email', answeredAt: new Date().toISOString() },
    { readerId: 'kobo', answer: 'yes', via: 'in_app', answeredAt: new Date().toISOString() },
  ],
};
const Wrap = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
);

describe('DeviceLinkMethodsAdmin', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (adminApi.get as jest.Mock).mockResolvedValue({ data: overview });
    (adminApi.post as jest.Mock).mockResolvedValue({ data: {} });
  });

  it('shows each method’s status, counts, a flag for recent "no" answers, and the history', async () => {
    render(<DeviceLinkMethodsAdmin />, { wrapper: Wrap });
    const kobo = (await screen.findByText('Kobo')).closest('li')!;
    expect(within(kobo).getByText(/^Verified/)).toBeInTheDocument();
    expect(within(kobo).getByText(/2 yes · 1 no/)).toBeInTheDocument();

    const boox = screen.getByText('Boox').closest('li')!;
    expect(within(boox).getByText('Not verified')).toBeInTheDocument();
    expect(within(boox).getByText(/3 “no” in the last 30 days/)).toBeInTheDocument();
    expect(within(boox).queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();

    expect(screen.getByText(/Recent answers \(2\)/)).toBeInTheDocument();
    expect(adminApi.get).toHaveBeenCalledWith('/digital-products/device-link-methods/admin');
  });

  it('Reset asks for confirmation, then un-verifies via the admin endpoint', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    render(<DeviceLinkMethodsAdmin />, { wrapper: Wrap });
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    await waitFor(() =>
      expect(adminApi.post).toHaveBeenCalledWith('/digital-products/device-link-methods/kobo/reset'),
    );
    expect(confirm).toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('declining the confirmation resets nothing', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    render(<DeviceLinkMethodsAdmin />, { wrapper: Wrap });
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    expect(adminApi.post).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('shows nothing for a user without access (the endpoint refuses)', async () => {
    (adminApi.get as jest.Mock).mockRejectedValue({ response: { status: 403 } });
    const { container } = render(<DeviceLinkMethodsAdmin />, { wrapper: Wrap });
    await waitFor(() => expect(adminApi.get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
