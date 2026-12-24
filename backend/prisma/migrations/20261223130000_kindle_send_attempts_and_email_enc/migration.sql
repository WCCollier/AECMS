-- FR-021 Phase 3: Kindle housekeeping.
-- ADDITIVE / LOOSENING ONLY (Live Deployment Policy):
--   * new table "kindle_send_attempts" (idempotency/retry record for POST /kindle/send)
--   * new nullable column "kindle_devices"."kindle_email_enc" (AES-256-GCM, dual-written)
--   * "kindle_devices"."kindle_email" relaxed to NULLABLE (a loosening: the currently deployed
--     code keeps working because the new code still dual-writes the plaintext column; a LATER
--     deploy stops writing it, and dropping it is deferred beyond that).
-- Existing rows are encrypted by the human-run script scripts/encrypt-kindle-emails-backfill.js.

-- CreateTable
CREATE TABLE "kindle_send_attempts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "digital_file_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "kindle_send_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "kindle_send_attempts_user_id_digital_file_id_request_id_key" ON "kindle_send_attempts"("user_id", "digital_file_id", "request_id");

-- CreateIndex
CREATE INDEX "kindle_send_attempts_created_at_idx" ON "kindle_send_attempts"("created_at");

-- AlterTable
ALTER TABLE "kindle_devices" ADD COLUMN "kindle_email_enc" TEXT;

-- AlterTable (loosening)
ALTER TABLE "kindle_devices" ALTER COLUMN "kindle_email" DROP NOT NULL;
