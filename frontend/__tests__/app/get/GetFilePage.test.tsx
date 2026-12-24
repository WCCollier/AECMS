import { render, screen } from '@testing-library/react';
import GetFilePage, { metadata } from '@/app/(site)/get/[token]/page';

const mockFetch = jest.fn();
beforeEach(() => {
  mockFetch.mockReset();
  (global as any).fetch = mockFetch;
});

const renderPage = async (token = 'tok_123') =>
  render(await GetFilePage({ params: Promise.resolve({ token }) }));

describe('/get/[token] landing page', () => {
  it('shows the title and a plain HTML POST form to the redeem endpoint (works without JS)', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ productName: 'My Book', format: 'epub', expiresAt: new Date().toISOString() }),
    });

    const { container } = await renderPage();

    expect(screen.getByText('My Book')).toBeInTheDocument();
    const form = container.querySelector('form')!;
    expect(form.getAttribute('method')).toBe('post');
    expect(form.getAttribute('action')).toBe('/api-proxy/digital-products/device-links/tok_123/redeem');
  });

  it('only does a read-only GET lookup when rendering (never the redeem POST)', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ productName: 'B', format: 'pdf', expiresAt: new Date().toISOString() }),
    });

    await renderPage();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(String(url)).toContain('/digital-products/device-links/tok_123');
    expect(String(url)).not.toContain('redeem');
    expect(init.method).toBeUndefined(); // default GET
    expect(init.cache).toBe('no-store');
  });

  it('shows a generic expired/used message (no form) for a dead link', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 410 });

    const { container } = await renderPage();

    expect(screen.getByText(/no longer valid/i)).toBeInTheDocument();
    expect(container.querySelector('form')).toBeNull();
  });

  it('is noindex and sends no referrer', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe('no-referrer');
  });
});
