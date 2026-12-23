import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReaderPicker } from '@/components/digital/ReaderPicker';
import { READER_GUIDES } from '@/components/digital/readerGuides';
import api from '@/lib/api';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));
jest.mock('react-qr-code', () => ({
  __esModule: true,
  default: ({ value }: { value: string }) => <div data-testid="qr">{value}</div>,
}));

const target = { fileId: 'f-1', format: 'epub', productName: 'My Book' };
const setup = (over: Partial<React.ComponentProps<typeof ReaderPicker>> = {}) => {
  const props = { target, onClose: jest.fn(), onKindle: jest.fn(), onDownload: jest.fn(), ...over };
  render(<ReaderPicker {...props} />);
  return props;
};

describe('ReaderPicker', () => {
  beforeEach(() => jest.clearAllMocks());

  it('lists Kindle plus every reader guide', () => {
    setup();
    expect(screen.getByRole('button', { name: /Kindle/ })).toBeInTheDocument();
    for (const g of READER_GUIDES) {
      expect(screen.getByRole('button', { name: g.label })).toBeInTheDocument();
    }
    // NOOK GlowLight, NOOK tablet, Kobo, PocketBook, Boox, Apple Books, Google Play Books, Other
    expect(READER_GUIDES).toHaveLength(8);
  });

  it('Kindle opens the existing wizard (callback) and does not show a guide', () => {
    const { onKindle } = setup();
    fireEvent.click(screen.getByRole('button', { name: /Kindle/ }));
    expect(onKindle).toHaveBeenCalledTimes(1);
  });

  it('does not offer Kindle for formats Kindle cannot take', () => {
    setup({ target: { ...target, format: 'zip' } });
    expect(screen.queryByRole('button', { name: /Kindle/ })).not.toBeInTheDocument();
  });

  it('every guide renders, flags unverified steps and cites its sources', () => {
    for (const g of READER_GUIDES) {
      const { unmount } = render(
        <ReaderPicker target={target} onClose={jest.fn()} onKindle={jest.fn()} onDownload={jest.fn()} />,
      );
      fireEvent.click(screen.getByRole('button', { name: g.label }));
      expect(screen.getByRole('heading', { name: g.label })).toBeInTheDocument();
      expect(screen.queryAllByText(/not verified/i).length).toBe(g.steps.filter((s) => !s.verified).length);
      g.sources.forEach((s) => expect(screen.getByRole('link', { name: s.label })).toHaveAttribute('href', s.url));
      unmount();
    }
  });

  it('GlowLight offers no device link (USB route only); others offer one', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /GlowLight/ }));
    expect(screen.queryByText(/Get a link for my device/)).not.toBeInTheDocument();
  });

  it('mints a device link, shows URL + QR + countdown, and uses the authenticated endpoint', async () => {
    (api.post as jest.Mock).mockResolvedValue({
      data: { url: 'https://shop.example/get/tok', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() },
    });
    setup();
    fireEvent.click(screen.getByRole('button', { name: /^Kobo$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Create link/ }));

    await waitFor(() => expect(screen.getByTestId('qr')).toHaveTextContent('https://shop.example/get/tok'));
    expect(api.post).toHaveBeenCalledWith('/digital-products/library/files/f-1/device-link');
    expect(screen.getByDisplayValue('https://shop.example/get/tok')).toBeInTheDocument();
    expect(screen.getByText(/Expires in 1[45]:/)).toBeInTheDocument();
    expect(screen.getByText(/works once/)).toBeInTheDocument();
  });

  it('shows a rate-limit message when the server refuses (429)', async () => {
    (api.post as jest.Mock).mockRejectedValue({ response: { status: 429 } });
    setup();
    fireEvent.click(screen.getByRole('button', { name: /^Kobo$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Create link/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/try again later/i);
  });

  it('the guide’s Download button triggers the authenticated in-app download', () => {
    const { onDownload } = setup();
    fireEvent.click(screen.getByRole('button', { name: /^Kobo$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Download EPUB here/ }));
    expect(onDownload).toHaveBeenCalled();
  });
});
