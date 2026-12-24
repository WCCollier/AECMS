-- FR-021: automated verification of Option C device links.
-- ADDITIVE ONLY: one nullable column on an existing table + two new tables. No data changes.
-- Old code never reads these; new code treats "no row" as "unverified".

-- AlterTable: which reader/method a device link was minted for (null for pre-existing links)
ALTER TABLE "digital_delivery_links" ADD COLUMN "reader_id" TEXT;

-- CreateTable
CREATE TABLE "device_link_confirmations" (
    "id" TEXT NOT NULL,
    "delivery_link_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "digital_file_id" TEXT NOT NULL,
    "reader_id" TEXT NOT NULL,
    "token_hash" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "answer" TEXT,
    "answered_at" TIMESTAMP(3),
    "answered_via" TEXT,
    "email_sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_link_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_link_method_status" (
    "reader_id" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3),
    "verified_by_confirmation_id" TEXT,
    "reset_at" TIMESTAMP(3),
    "reset_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "device_link_method_status_pkey" PRIMARY KEY ("reader_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "device_link_confirmations_delivery_link_id_key" ON "device_link_confirmations"("delivery_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "device_link_confirmations_token_hash_key" ON "device_link_confirmations"("token_hash");

-- CreateIndex
CREATE INDEX "device_link_confirmations_user_id_answer_idx" ON "device_link_confirmations"("user_id", "answer");

-- CreateIndex
CREATE INDEX "device_link_confirmations_reader_id_created_at_idx" ON "device_link_confirmations"("reader_id", "created_at");
