import { publicName } from '@/lib/publicName';

describe('publicName', () => {
  it('uses the username', () => expect(publicName({ username: 'writer' })).toBe('writer'));
  it('falls back to a generic label, never to anything else on the object', () => {
    const user: any = { username: null, email: 'a@b.c', first_name: 'Ada' };
    expect(publicName(user)).toBe('Member');
    expect(publicName({ username: '  ' })).toBe('Member');
    expect(publicName(null, 'Unknown')).toBe('Unknown');
  });
});
