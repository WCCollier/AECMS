/**
 * FR-021 — digital products are members-only.
 *
 * Downloads live in the signed-in member library (permanent entitlements), so no order that
 * contains a digital product may be created or paid for by a guest, regardless of the
 * product's `guest_purchaseable` flag or the guest role's `purchase.digital` capability.
 * One helper so the order, payment-intent and free-checkout paths cannot drift apart.
 */
export const DIGITAL_ACCOUNT_REQUIRED_MESSAGE =
  'An account is required to purchase digital products. Please sign in or create an account.';

type ItemWithProduct = { product?: { product_type?: string | null } | null };

/** True when any line item is a digital product. */
export function orderHasDigital(
  items: ItemWithProduct[] | null | undefined,
): boolean {
  return (items ?? []).some((i) => i?.product?.product_type === 'digital');
}

/** True when this order may not proceed without an authenticated owner. */
export function orderRequiresAccount(
  order: { user_id?: string | null },
  items: ItemWithProduct[] | null | undefined,
): boolean {
  return !order.user_id && orderHasDigital(items);
}
