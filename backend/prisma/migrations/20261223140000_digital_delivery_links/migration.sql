-- FR-021 Phase 5 (Option C): short-lived, single-use device links.
-- ADDITIVE ONLY: one new table. Only the SHA-256 of the token is stored.

-- CreateTable
CREATE TABLE "digital_delivery_links" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "digital_file_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "superseded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "digital_delivery_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "digital_delivery_links_token_hash_key" ON "digital_delivery_links"("token_hash");

-- CreateIndex
CREATE INDEX "digital_delivery_links_user_id_digital_file_id_idx" ON "digital_delivery_links"("user_id", "digital_file_id");

-- CreateIndex
CREATE INDEX "digital_delivery_links_expires_at_idx" ON "digital_delivery_links"("expires_at");
