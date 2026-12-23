-- FR-021 Phase 1 data fix: digital products are members-only.
-- DATA ONLY and idempotent (re-running changes nothing): no schema change, no constraint change.
-- The application also forces guest_purchaseable = false for digital products on create/update
-- and refuses guest digital checkout regardless of this flag; this just normalises old rows.
UPDATE "products"
   SET "guest_purchaseable" = false
 WHERE "product_type"::text = 'digital'
   AND "guest_purchaseable" = true;
