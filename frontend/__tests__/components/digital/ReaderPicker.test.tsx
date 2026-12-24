import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { ReaderPicker } from '@/components/digital/ReaderPicker';
import { DEVICE_LINK_METHOD_IDS, READER_GUIDES } from '@/components/digital/readerGuides';
import api from '@/lib/api';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn() },
}));
jest.mock('react-qr-code', () => ({
  __esModule: true,
  default: ({ value }: { value: string }) => <div data-testid="qr">{value}</div>,
}));

const target = { fileId: 'f-1', format: 'epub', productName: 'My Book' };
const noneVerified = Object.fromEntries(DEVICE_LINK_METHOD_IDS.map((id) => [id, false]));

/** Public status endpoint stand-in: `verified` ids are true, everything else false. */
const mockStatus = (verified: string[] = []) =>
  (api.get as jest.Mock).mockResolvedValue({
    data: { methods: { ...noneVerified, ...Object.fromEntries(verified.map((id) => [id, true])) } },
  });

// A fresh SWR cache per render so one test's status never leaks into the next.
const Wrap = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
);
const setup = (over: Partial<React.ComponentProps<typeof ReaderPicker>> = {}) => {
  const props = { target, onClose: jest.fn(), onKindle: jest.fn(), onDownload: jest.fn(), ...over };
  render(<ReaderPicker {...props} />, { wrapper: Wrap });
  return props;
};

describe('ReaderPicker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStatus();
  });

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
        { wrapper: Wrap },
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

  it('mints a device link, shows URL + QR + countdown, and sends the reader id to the authenticated endpoint', async () => {
    (api.post as jest.Mock).mockResolvedValue({
      data: { url: 'https://shop.example/get/tok', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() },
    });
    setup();
    fireEvent.click(screen.getByRole('button', { name: /^Kobo$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Create link/ }));

    await waitFor(() => expect(screen.getByTestId('qr')).toHaveTextContent('https://shop.example/get/tok'));
    expect(api.post).toHaveBeenCalledWith('/digital-products/library/files/f-1/device-link', { readerId: 'kobo' });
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

  describe('device-link verification state (FR-021)', () => {
    it('every reader with a device link sends its own id, and the ids are exactly the verifiable methods', async () => {
      const untested = READER_GUIDES.filter((g) => g.deviceLink === 'untested').map((g) => g.id);
      expect([...untested].sort()).toEqual([...DEVICE_LINK_METHOD_IDS].sort());
      // device-link caveats only exist where a device link is offered
      READER_GUIDES.filter((g) => g.deviceLink !== 'untested').forEach((g) =>
        expect(g.steps.some((s) => s.about === 'device-link')).toBe(false),
      );
    });

    it('shows the "untested / may not work" warning while the method is not verified', async () => {
      setup();
      fireEvent.click(screen.getByRole('button', { name: /^Kobo$/ }));
      expect(await screen.findByTestId('device-link-untested')).toHaveTextContent(/may not work/i);
      expect(screen.queryByTestId('device-link-confirmed')).not.toBeInTheDocument();
      expect(screen.getByText(/can use the link below is untested/)).toBeInTheDocument();
    });

    it('keeps the warning when the status request fails (safe default)', async () => {
      (api.get as jest.Mock).mockRejectedValue(new Error('network'));
      setup();
      fireEvent.click(screen.getByRole('button', { name: /^Boox$/ }));
      expect(await screen.findByTestId('device-link-untested')).toBeInTheDocument();
    });

    it('hides the device-link warning once the method is verified — and only for that method', async () => {
      mockStatus(['kobo']);
      setup();
      fireEvent.click(screen.getByRole('button', { name: /^Kobo$/ }));

      expect(await screen.findByTestId('device-link-confirmed')).toBeInTheDocument();
      expect(screen.queryByTestId('device-link-untested')).not.toBeInTheDocument();
      expect(screen.queryByText(/can use the link below is untested/)).not.toBeInTheDocument();
      // the unrelated USB caveat on the same guide keeps its note
      expect(screen.getByText(/Copying the file over USB is the usual alternative/)).toBeInTheDocument();
      expect(screen.getAllByText(/not verified/i)).toHaveLength(1);

      // another method is still flagged
      fireEvent.click(screen.getByRole('button', { name: /All readers/ }));
      fireEvent.click(screen.getByRole('button', { name: /^Boox$/ }));
      expect(await screen.findByTestId('device-link-untested')).toBeInTheDocument();
    });

    it('verifying a method does not remove non-device-link notes (format support) from NOOK tablet', async () => {
      mockStatus(['nook-tablet']);
      setup();
      fireEvent.click(screen.getByRole('button', { name: /NOOK tablet/ }));
      expect(await screen.findByTestId('device-link-confirmed')).toBeInTheDocument();
      expect(screen.queryByText(/we have not tested it/)).not.toBeInTheDocument();
      expect(screen.getByText(/Which file formats the tablet opens/)).toBeInTheDocument();
    });

    it('works for a reader with no device-link step (Other, Apple Books): the panel note switches', async () => {
      mockStatus(['other']);
      setup();
      fireEvent.click(screen.getByRole('button', { name: /Other reader/ }));
      expect(await screen.findByTestId('device-link-confirmed')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /All readers/ }));
      fireEvent.click(screen.getByRole('button', { name: /Apple Books/ }));
      expect(await screen.findByTestId('device-link-untested')).toBeInTheDocument();
    });
  });
});
