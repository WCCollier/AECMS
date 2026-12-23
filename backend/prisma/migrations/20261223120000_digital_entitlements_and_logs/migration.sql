-- FR-021: permanent member library (entitlements + per-download log + optional per-product cap).
-- ADDITIVE ONLY (Live Deployment Policy): two new tables and one nullable column. The legacy
-- "digital_downloads" table and the "digital_product_files.max_downloads" column are untouched.

-- CreateTable
CREATE TABLE "digital_entitlements" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "order_id" TEXT,
    "source" TEXT NOT NULL DEFAULT 'purchase',
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "digital_entitlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "digital_download_logs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "digital_file_id" TEXT,
    "format" TEXT,
    "channel" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "failure_reason" TEXT,
    "ip_hash" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "digital_download_logs_pkey" PRIMARY KEY ("id")
);

-- AlterTable (nullable: null = unlimited)
ALTER TABLE "products" ADD COLUMN "digital_download_cap" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "digital_entitlements_user_id_product_id_key" ON "digital_entitlements"("user_id", "product_id");

-- CreateIndex
CREATE INDEX "digital_entitlements_product_id_idx" ON "digital_entitlements"("product_id");

-- CreateIndex
CREATE INDEX "digital_download_logs_user_id_product_id_created_at_idx" ON "digital_download_logs"("user_id", "product_id", "created_at");

-- CreateIndex
CREATE INDEX "digital_download_logs_created_at_idx" ON "digital_download_logs"("created_at");

-- AddForeignKey
ALTER TABLE "digital_entitlements" ADD CONSTRAINT "digital_entitlements_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "digital_entitlements" ADD CONSTRAINT "digital_entitlements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Backfill: one entitlement per (user, title) from existing PAID orders, so every current buyer
-- keeps access the moment this deploys. Idempotent (ON CONFLICT DO NOTHING).
--   * source (a): paid orders that contain digital items (order_items -> products)
--   * source (b): legacy digital_downloads rows (order -> file -> product)
--   * "paid" = paid_at is set and the order was not cancelled / refunded / left pending
--   * orders with user_id IS NULL (guest orders) are NOT backfilled — see
--     backend/scripts/report-guest-digital-orders.js, which lists them for staff.
-- ---------------------------------------------------------------------------------------------
INSERT INTO "digital_entitlements"
    ("id", "user_id", "product_id", "order_id", "source", "granted_at", "created_at", "updated_at")
SELECT gen_random_uuid()::text, s."user_id", s."product_id", s."order_id", 'backfill',
       s."granted_at", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (
    SELECT DISTINCT ON (x."user_id", x."product_id")
           x."user_id", x."product_id", x."order_id", x."granted_at"
    FROM (
        SELECT o."user_id" AS "user_id", oi."product_id" AS "product_id", o."id" AS "order_id",
               COALESCE(o."paid_at", o."created_at") AS "granted_at"
        FROM "orders" o
        JOIN "order_items" oi ON oi."order_id" = o."id"
        JOIN "products" p ON p."id" = oi."product_id"
        WHERE o."user_id" IS NOT NULL
          AND o."paid_at" IS NOT NULL
          AND o."status"::text NOT IN ('pending', 'cancelled', 'refunded')
          AND p."product_type"::text = 'digital'
        UNION ALL
        SELECT o."user_id", f."product_id", o."id", COALESCE(o."paid_at", o."created_at")
        FROM "digital_downloads" d
        JOIN "orders" o ON o."id" = d."order_id"
        JOIN "digital_product_files" f ON f."id" = d."digital_file_id"
        WHERE o."user_id" IS NOT NULL
          AND o."paid_at" IS NOT NULL
          AND o."status"::text NOT IN ('pending', 'cancelled', 'refunded')
    ) x
    ORDER BY x."user_id", x."product_id", x."granted_at"
) s
ON CONFLICT ("user_id", "product_id") DO NOTHING;
