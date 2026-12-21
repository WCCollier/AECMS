/** @jest-environment node */
import { NextRequest } from 'next/server';

const fetchMock = jest.fn();
beforeAll(() => { (global as any).fetch = fetchMock; });
beforeEach(() => fetchMock.mockReset());

describe('middleware scanner short-circuit', () => {
  it('answers junk paths with 404 and never calls the backend', async () => {
    const { middleware } = await import('@/middleware');
    for (const p of ['/wp-login.php', '/.env', '/xmlrpc.php', '/anything.php']) {
      const res = await middleware(new NextRequest(`https://example.com${p}`));
      expect(res.status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still checks setup status for normal pages', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ required: false }) });
    const { middleware } = await import('@/middleware');
    const res = await middleware(new NextRequest('https://example.com/shop'));
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalled();
  });
});
