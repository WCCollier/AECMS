import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ConfirmDeliveryPage, { metadata } from '@/app/(site)/confirm-delivery/[token]/page';
import api from '@/lib/api';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));

const mockFetch = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  mockFetch.mockReset();
  (global as any).fetch = mockFetch;
});

const renderPage = async (token = 'tok_abc') =>
  render(await ConfirmDeliveryPage({ params: Promise.resolve({ token }) }));

const meta = { productName: 'My Book', format: 'epub', readerLabel: 'Kobo', expiresAt: new Date().toISOString() };

describe('/confirm-delivery/[token] landing page', () => {
  it('opening the page only does a read-only GET and records NOTHING (mail scanners prefetch links)', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => meta });

    await renderPage();

    expect(screen.getByText(/arrive and open on your Kobo/)).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(String(url)).toContain('/digital-products/device-link-confirmations/tok_abc');
    expect(String(url)).not.toContain('answer');
    expect(init.method).toBeUndefined();
    expect(init.cache).toBe('no-store');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('is never indexed or cached and leaks no referrer', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect((metadata as any).referrer).toBe('no-referrer');
  });

  it('only a button press POSTs the answer, to this token', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => meta });
    (api.post as jest.Mock).mockResolvedValue({ data: { ok: true } });
    await renderPage();

    fireEvent.click(screen.getByRole('button', { name: /Yes, it worked/ }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/digital-products/device-link-confirmations/tok_abc/answer', {
        answer: 'yes',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/thank you/i);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('"No" posts a no', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => meta });
    (api.post as jest.Mock).mockResolvedValue({ data: { ok: true } });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(expect.stringContaining('/answer'), { answer: 'no' }),
    );
  });

  it('a link that was already answered (410 on POST) shows a closed message, not an error', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => meta });
    (api.post as jest.Mock).mockRejectedValue({ response: { status: 410 } });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Yes, it worked/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already answered or has expired/i);
  });

  it('a dead/unknown/expired token shows a generic closed page with no buttons', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 410 });
    await renderPage('nope');
    expect(screen.getByText(/question is closed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
