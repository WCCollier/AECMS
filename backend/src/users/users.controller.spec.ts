import 'reflect-metadata';
import { UsersController } from './users.controller';
import { CAPABILITIES_KEY } from '../capabilities/decorators/requires-capability.decorator';

const caps = (name: keyof UsersController | 'class') =>
  name === 'class'
    ? Reflect.getMetadata(CAPABILITIES_KEY, UsersController)
    : Reflect.getMetadata(CAPABILITIES_KEY, UsersController.prototype[name]);

describe('UsersController', () => {
  const auth: any = {
    listUsers: jest.fn().mockResolvedValue({ data: [] }),
    setMfaExempt: jest.fn().mockResolvedValue({}),
    resetTwoFactor: jest.fn().mockResolvedValue({}),
  };
  const capabilities: any = { can: jest.fn() };
  const controller = new UsersController(auth, capabilities);
  const req = { user: { id: 'actor', session_type: 'backstage' } };

  beforeEach(() => jest.clearAllMocks());

  it('gates the MFA endpoints on user.manage_mfa and the list on either capability', () => {
    expect(caps('class')).toEqual(['user.assign_role']);
    expect(caps('setMfaExempt')).toEqual(['user.manage_mfa']);
    expect(caps('resetTwoFactor')).toEqual(['user.manage_mfa']);
    expect(caps('listUsers')).toEqual(['user.assign_role', 'user.manage_mfa']);
  });

  it('includes MFA fields only when the actor holds user.manage_mfa on a capable session', async () => {
    capabilities.can.mockResolvedValue(true);
    await controller.listUsers(req, '2', '10', 'q');
    expect(capabilities.can).toHaveBeenCalledWith(req.user, 'user.manage_mfa');
    expect(auth.listUsers).toHaveBeenCalledWith(2, 10, 'q', true);

    capabilities.can.mockResolvedValue(false);
    await controller.listUsers(req);
    expect(auth.listUsers).toHaveBeenLastCalledWith(1, 20, undefined, false);
  });

  it('delegates mfa-exempt and reset-2fa with the acting user id', async () => {
    await controller.setMfaExempt(req, 't', { exempt: true });
    expect(auth.setMfaExempt).toHaveBeenCalledWith('actor', 't', true);
    await controller.resetTwoFactor(req, 't', { totp_code: '123456' });
    expect(auth.resetTwoFactor).toHaveBeenCalledWith('actor', 't', '123456');
  });
});
