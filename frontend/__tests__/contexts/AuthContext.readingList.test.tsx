import { act, render, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import api from '@/lib/api';
import { unmatchedStore, clearReadingListDevice } from '@/lib/readingList/localStore';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
  setAccessToken: jest.fn(),
  getAccessToken: jest.fn(() => null),
  getErrorMessage: (e: any) => e?.message ?? 'error',
  getSessionId: jest.fn(() => null),
  resetSessionId: jest.fn(),
}));
jest.mock('swr', () => ({ __esModule: true, default: jest.fn(), mutate: jest.fn() }));
jest.mock('@/lib/readingList/localStore', () => {
  const purgeOtherUsers = jest.fn().mockResolvedValue(undefined);
  return { unmatchedStore: () => ({ purgeOtherUsers }), clearReadingListDevice: jest.fn(), __purge: purgeOtherUsers };
});
const mockApi = api as jest.Mocked<typeof api>;
const purge = (jest.requireMock('@/lib/readingList/localStore') as any).__purge as jest.Mock;

let ctx: ReturnType<typeof useAuth>;
const Probe = () => {
  ctx = useAuth();
  return null;
};
const mount = () => render(<AuthProvider><Probe /></AuthProvider>);

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
});

it('register() stores no tokens', async () => {
  mockApi.post.mockResolvedValueOnce({ data: { message: 'ok', userId: 'u1', accessToken: 'a', refreshToken: 'r' } });
  mount();
  await act(async () => ctx.register({ email: 'a@b.test', username: 'abc', password: 'x' } as any));
  expect(localStorage.getItem('refresh_token')).toBeNull();
  expect(localStorage.getItem('access_token')).toBeNull();
  expect(require('@/lib/api').setAccessToken).not.toHaveBeenCalled();
});

it('login by a user purges every other user\'s on-device reading-list records', async () => {
  mockApi.post.mockResolvedValueOnce({ data: { accessToken: 'a', refreshToken: 'r', user: { id: 'u2' } } });
  mount();
  await act(async () => ctx.login({ email: 'a@b.test', password: 'x' } as any));
  expect(purge).toHaveBeenCalledWith('u2');
});

it('logout clears the reading-list device store', async () => {
  mockApi.post.mockResolvedValue({ data: {} });
  mount();
  await act(async () => ctx.logout());
  await waitFor(() => expect(clearReadingListDevice).toHaveBeenCalled());
});
