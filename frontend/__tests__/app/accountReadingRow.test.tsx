import { render, screen } from '@testing-library/react';
import { AccountPageClient } from '@/app/(site)/account/AccountPageClient';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => ({ get: () => null }) }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', email: 'a@b.test', username: 'abc', role: 'member' }, logout: jest.fn(), isLoading: false, refreshUser: jest.fn() }),
}));
jest.mock('@/hooks/useOrders', () => ({ useOrders: () => ({ orders: [], isLoading: false }) }));
jest.mock('@/lib/api', () => ({ __esModule: true, default: {}, getErrorMessage: () => 'e' }));
jest.mock('@/components/digital/DigitalLibraryPanel', () => ({ DigitalLibraryPanel: () => null }));
jest.mock('@/components/agent/AgentTokenManager', () => ({ AgentTokenManager: () => null }));
jest.mock('@/components/comments/CommentForm', () => ({ CommentForm: () => null }));
jest.mock('@/lib/swr', () => ({ fetcher: jest.fn() }));

let summary: { data?: unknown; isLoading: boolean } = { isLoading: false };
jest.mock('swr', () => ({
  __esModule: true,
  default: (key: string | null) => (key === '/recommendations/me/reading-list/summary' ? summary : { data: undefined, isLoading: false, mutate: jest.fn() }),
}));

it('hides the Reading list row when the summary 404s (no data)', () => {
  summary = { isLoading: false };
  render(<AccountPageClient />);
  expect(screen.queryByText('Reading list')).toBeNull();
});

it('shows a skeleton while loading, with no row text', () => {
  summary = { isLoading: true };
  const { container } = render(<AccountPageClient />);
  expect(screen.queryByText('Reading list')).toBeNull();
  expect(container.querySelector('.animate-pulse')).not.toBeNull();
});

it('shows the count and a Manage link when enabled', () => {
  summary = { isLoading: false, data: { enabled: true, total: 12, archived: 1, last_import_at: null, recommendations_path: '/recommendations' } };
  render(<AccountPageClient />);
  expect(screen.getByText('Reading list')).toBeInTheDocument();
  expect(screen.getByText(/12 books/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Manage' }).getAttribute('href')).toBe('/account/reading-list');
});
