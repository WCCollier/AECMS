import {
  orderHasDigital,
  orderRequiresAccount,
} from './digital-account-policy';

const digital = { product: { product_type: 'digital' } };
const physical = { product: { product_type: 'physical' } };

describe('digital account policy (members-only digital)', () => {
  it('detects digital line items, including in mixed carts', () => {
    expect(orderHasDigital([physical, digital])).toBe(true);
    expect(orderHasDigital([physical])).toBe(false);
    expect(orderHasDigital(undefined)).toBe(false);
  });

  it('requires an account for a guest order containing digital', () => {
    expect(orderRequiresAccount({ user_id: null }, [digital])).toBe(true);
    expect(orderRequiresAccount({}, [physical, digital])).toBe(true);
  });

  it('does not block member orders or guest orders without digital', () => {
    expect(orderRequiresAccount({ user_id: 'u1' }, [digital])).toBe(false);
    expect(orderRequiresAccount({ user_id: null }, [physical])).toBe(false);
  });
});
