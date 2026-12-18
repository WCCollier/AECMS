import { AgentTokensController } from './agent-tokens.controller';

const make = (held: string[]) => {
  const tokens: any = { create: jest.fn(async (_u, _e, i) => ({ token: 't', ...i })), list: jest.fn(), revoke: jest.fn() };
  const auth: any = { assertPassword: jest.fn(async () => undefined), assertTotp: jest.fn(async () => undefined) };
  const caps: any = { can: jest.fn(async (_u, c) => held.includes(c)) };
  return { c: new AgentTokensController(tokens, auth, caps), tokens, auth, caps };
};
const cust = (id = 'u1') => ({ user: { id, session_type: 'customer' } });
const back = (id = 'u1') => ({ user: { id, session_type: 'backstage' } });

describe('AgentTokensController', () => {
  it('customer create checks the password first, then keeps only held capabilities', async () => {
    const { c, auth, tokens } = make(['comment.article']);
    await c.createCustomer(cust(), { name: 'Bot', capabilities: ['comment.article', 'review.article'], expires_in_days: 30, password: 'pw' });
    expect(auth.assertPassword).toHaveBeenCalledWith('u1', 'pw');
    expect(tokens.create.mock.calls[0][2].capabilities).toEqual(['comment.article']);
  });

  it('a wrong password stops creation', async () => {
    const { c, auth, tokens } = make(['comment.article']);
    auth.assertPassword.mockRejectedValueOnce(new Error('bad'));
    await expect(c.createCustomer(cust('u2'), { name: 'B', capabilities: ['comment.article'], expires_in_days: 30, password: 'x' })).rejects.toThrow('bad');
    expect(tokens.create).not.toHaveBeenCalled();
  });

  it('a backstage session cannot use the customer routes, and the reverse for options', async () => {
    const { c } = make([]);
    await expect(c.createCustomer(back(), { name: 'B', capabilities: [], expires_in_days: 1, password: 'x' })).rejects.toThrow('customer session');
    await expect(c.options(back())).rejects.toThrow('Not allowed');
  });

  it('backstage create needs a TOTP check', async () => {
    const { c, auth, tokens } = make(['article.create']);
    await c.createBackstage(back('u3'), { name: 'B', capabilities: ['article.create', 'page.create'], expires_in_days: 7, totp_code: '123456' });
    expect(auth.assertTotp).toHaveBeenCalledWith('u3', '123456');
    expect(tokens.create.mock.calls[0][2].capabilities).toEqual(['article.create']);
  });

  it('limits repeated attempts', async () => {
    const { c } = make(['comment.article']);
    const body = { name: 'B', capabilities: ['comment.article'], expires_in_days: 1, password: 'x' };
    for (let i = 0; i < 10; i++) await c.createCustomer(cust('spam'), body);
    await expect(c.createCustomer(cust('spam'), body)).rejects.toThrow('Too many attempts');
  });
});
