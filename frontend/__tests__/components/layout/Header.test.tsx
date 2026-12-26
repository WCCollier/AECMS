import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';

const navTree = [
  {
    id: '1', title: 'Fantasy', slug: 'fantasy', parent_id: null, nav_order: 0,
    children: [
      {
        id: '2', title: 'Fiction Reviews', slug: 'fiction-reviews', parent_id: '1', nav_order: 0,
        children: [
          { id: '3', title: 'Recommendations', slug: 'recommendations', parent_id: '2', nav_order: 0 },
        ],
      },
      { id: '4', title: 'About', slug: 'about', parent_id: '1', nav_order: 1, children: [] },
    ],
  },
];

jest.mock('swr', () => ({ __esModule: true, default: () => ({ data: navTree }) }));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: null, isAuthenticated: false, login: jest.fn(), logout: jest.fn() }),
}));
jest.mock('@/hooks/useCart', () => ({ useCart: () => ({ itemCount: 0 }) }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
  getErrorMessage: (e: any) => String(e),
}));

import { Header } from '@/components/layout/Header';

beforeAll(() => {
  (global as any).ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
});

describe('Header navigation', () => {
  it('desktop dropdown shows level-2 and level-3 links on hover', () => {
    render(<Header siteTitle="Site" />);
    const desktopNav = screen.getAllByRole('navigation')[0];
    expect(within(desktopNav).queryByText('Fiction Reviews')).toBeNull();

    fireEvent.mouseEnter(within(desktopNav).getByText('Fantasy').closest('div.relative')!);

    expect(within(desktopNav).getByText('Fiction Reviews').closest('a')).toHaveAttribute('href', '/fantasy/fiction-reviews');
    expect(within(desktopNav).getByText('About').closest('a')).toHaveAttribute('href', '/fantasy/about');
    const grand = within(desktopNav).getByText('Recommendations').closest('a');
    expect(grand).toHaveAttribute('href', '/fantasy/fiction-reviews/recommendations');
    expect(within(desktopNav).getByRole('list', { name: 'Fiction Reviews pages' })).toBeInTheDocument();
  });

  it('mobile menu shows level-3 link and closes on click', () => {
    render(<Header siteTitle="Site" />);
    fireEvent.click(screen.getAllByRole('button').find((b) => b.className.includes('md:hidden'))!);

    const link = screen.getByText('Recommendations').closest('a')!;
    expect(link).toHaveAttribute('href', '/fantasy/fiction-reviews/recommendations');
    expect(screen.getByText('Fiction Reviews').closest('a')).toHaveAttribute('href', '/fantasy/fiction-reviews');

    fireEvent.click(link);
    expect(screen.queryByText('Recommendations')).toBeNull();
  });
});
