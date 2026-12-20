import { render, screen } from '@testing-library/react';
import { CommentCard } from '@/components/comments/CommentCard';

jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
jest.mock('@/lib/api', () => ({ __esModule: true, default: { delete: jest.fn() }, getErrorMessage: (e: unknown) => String(e) }));
jest.mock('@/components/comments/CommentForm', () => ({ CommentForm: () => null }));

const base = {
  id: 'c1', content: 'Great read', title: null, user_id: 'u1', article_id: 'a1', product_id: null,
  parent_id: null, ratings: [], replies: [], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  verified_purchase: false, article: null, product: null, status: 'approved',
} as any;

describe('CommentCard names', () => {
  it('shows the username', () => {
    render(<CommentCard comment={{ ...base, user: { id: 'u1', username: 'writer' } }} onMutate={() => undefined} />);
    expect(screen.getByText('writer')).toBeInTheDocument();
  });

  it('shows a generic label, not an email or real name, even if the payload carries them', () => {
    const { container } = render(
      <CommentCard
        comment={{ ...base, user: { id: 'u1', username: null, email: 'private@example.com', first_name: 'Ada', last_name: 'Lovelace' } }}
        onMutate={() => undefined}
      />,
    );
    expect(screen.getByText('Member')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/private@example\.com|private|Ada|Lovelace/);
  });

  it('labels a deleted account', () => {
    render(<CommentCard comment={{ ...base, user: null }} onMutate={() => undefined} />);
    expect(screen.getByText('Anonymous')).toBeInTheDocument();
  });
});
