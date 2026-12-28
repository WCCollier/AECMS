-- Recommendations dataset versioning, Phase A (additive only; idempotent)
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "label" TEXT;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "content_hash" VARCHAR(64);
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "base_revision" INTEGER;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "base_dataset_id" TEXT;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "supersedes_id" TEXT;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "published_revision" INTEGER;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "summary" TEXT;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "client_run_id" VARCHAR(120);
CREATE INDEX IF NOT EXISTS "recommendation_datasets_content_hash_idx" ON "recommendation_datasets"("content_hash");

CREATE TABLE IF NOT EXISTS "recommendation_graph_state" (
  "key" TEXT NOT NULL DEFAULT 'graph',
  "revision" INTEGER NOT NULL DEFAULT 0,
  "last_publish_revision" INTEGER NOT NULL DEFAULT 0,
  "last_dataset_id" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_graph_state_pkey" PRIMARY KEY ("key")
);
INSERT INTO "recommendation_graph_state" ("key", "revision", "last_publish_revision") VALUES ('graph', 0, 0) ON CONFLICT ("key") DO NOTHING;
