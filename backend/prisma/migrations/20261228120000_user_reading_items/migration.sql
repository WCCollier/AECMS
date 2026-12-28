-- Phase 32 PR 1: member reading list (PRD 17, 9.2). New tables only; additive and idempotent (re-running is a no-op).
-- Requires PR 0's recommendation_nodes (FK), so PR 0 must be deployed first.
CREATE TABLE IF NOT EXISTS "user_reading_profiles" (
  "user_id" TEXT NOT NULL,
  "keep_unmatched" BOOLEAN NOT NULL DEFAULT false,
  "consented_at" TIMESTAMP(3),
  "last_import_at" TIMESTAMP(3),
  "last_import_source" VARCHAR(16),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_reading_profiles_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "user_reading_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "user_reading_items" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "node_id" TEXT,
  "source_key" VARCHAR(80) NOT NULL,
  "status" VARCHAR(12) NOT NULL DEFAULT 'read',
  "rating" INTEGER,
  "rating_source" VARCHAR(8),
  "read_at" DATE,
  "source" VARCHAR(16) NOT NULL,
  "match_method" VARCHAR(20),
  "match_state" VARCHAR(12) NOT NULL DEFAULT 'matched',
  "title" VARCHAR(300),
  "author" VARCHAR(200),
  "identifiers" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_reading_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_reading_items_rating_chk" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5),
  CONSTRAINT "user_reading_items_rating_source_chk" CHECK ("rating_source" IS NULL OR "rating_source" IN ('manual','import')),
  CONSTRAINT "user_reading_items_rating_pair_chk" CHECK (("rating" IS NULL) = ("rating_source" IS NULL)),
  CONSTRAINT "user_reading_items_state_chk" CHECK ("match_state" IN ('matched','unmatched','dismissed')),
  CONSTRAINT "user_reading_items_node_chk" CHECK (("match_state" = 'matched') = ("node_id" IS NOT NULL)),
  CONSTRAINT "user_reading_items_matched_key_chk" CHECK ("match_state" <> 'matched' OR "source_key" = 'n:' || "node_id"),
  CONSTRAINT "user_reading_items_unmatched_title_chk" CHECK ("match_state" = 'matched' OR "title" IS NOT NULL),
  CONSTRAINT "user_reading_items_minimized_chk" CHECK ("match_state" <> 'matched' OR ("title" IS NULL AND "author" IS NULL AND "identifiers" IS NULL)),
  CONSTRAINT "user_reading_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "user_reading_items_node_id_fkey" FOREIGN KEY ("node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "user_reading_items_user_id_source_key_key" ON "user_reading_items"("user_id","source_key");
CREATE UNIQUE INDEX IF NOT EXISTS "user_reading_items_user_id_node_id_key" ON "user_reading_items"("user_id","node_id");
CREATE INDEX IF NOT EXISTS "user_reading_items_user_id_match_state_idx" ON "user_reading_items"("user_id","match_state");
CREATE INDEX IF NOT EXISTS "user_reading_items_node_id_idx" ON "user_reading_items"("node_id");
