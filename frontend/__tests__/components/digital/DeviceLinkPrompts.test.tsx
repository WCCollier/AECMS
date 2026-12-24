import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { DeviceLinkPrompts } from '@/components/digital/DeviceLinkPrompts';
import api from '@/lib/api';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn() },
  getErrorMessage: () => 'boom',
}));

const prompt = { id: 'c-1', readerId: 'kobo', readerLabel: 'Kobo', productName: 'My Book', format: 'epub' };
const Wrap = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
);

describe('DeviceLinkPrompts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (api.get as jest.Mock).mockImplementation(async (url: string) =>
      url.includes('prompts') ? { data: { data: [prompt] } } : { data: { methods: {} } },
    );
    (api.post as jest.Mock).mockResolvedValue({ data: { ok: true } });
  });

  it('renders nothing when there are no open prompts', async () => {
    (api.get as jest.Mock).mockResolvedValue({ data: { data: [] } });
    const { container } = render(<DeviceLinkPrompts />, { wrapper: Wrap });
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('asks about the title and reader, and "yes" posts the answer for that prompt only', async () => {
    render(<DeviceLinkPrompts />, { wrapper: Wrap });
    expect(await screen.findByText(/arrive and open on your Kobo/)).toBeInTheDocument();
    expect(screen.getByText('My Book')).toBeInTheDocument();

    (api.get as jest.Mock).mockResolvedValue({ data: { data: [] } }); // gone after answering
    fireEvent.click(screen.getByRole('button', { name: /Yes, it worked/ }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/digital-products/library/device-link-prompts/c-1/answer', {
        answer: 'yes',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/glad it worked/i);
    await waitFor(() => expect(screen.queryByText(/arrive and open/)).not.toBeInTheDocument());
  });

  it('"no" posts a no and points to the other routes', async () => {
    render(<DeviceLinkPrompts />, { wrapper: Wrap });
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/digital-products/library/device-link-prompts/c-1/answer', {
        answer: 'no',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/USB or cloud/i);
  });

  it('a prompt that was already answered/expired (410) is dropped without an error', async () => {
    (api.post as jest.Mock).mockRejectedValue({ response: { status: 410 } });
    render(<DeviceLinkPrompts />, { wrapper: Wrap });
    (api.get as jest.Mock).mockResolvedValue({ data: { data: [] } });
    fireEvent.click(await screen.findByRole('button', { name: /Yes, it worked/ }));
    await waitFor(() => expect(screen.queryByText(/arrive and open/)).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a server error keeps the prompt and shows an error', async () => {
    (api.post as jest.Mock).mockRejectedValue({ response: { status: 500 } });
    render(<DeviceLinkPrompts />, { wrapper: Wrap });
    fireEvent.click(await screen.findByRole('button', { name: /Yes, it worked/ }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/arrive and open/)).toBeInTheDocument();
  });
});
