-- Recommendations dataset versioning, Phase B (additive only; idempotent).
--
-- Timestamp rationale: Phase B lands on the TAIL of the recommendations migrations, after
--   20261228100000_recommendation_dataset_versioning   (Phase A, shipped in PR #16)
--   20261228120000_user_reading_items                  (PR #13, being renamed to this timestamp)
-- and after PR #14, so 20261228140000 sorts after every migration that can merge before it. It touches only
-- recommendation_* tables and has no dependency on the reading-list tables.
--
-- 1. Restore lineage on datasets (a restore is a NEW draft; the archived source row is never modified).
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "restores_dataset_id" TEXT;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "restores_revision" INTEGER;
CREATE INDEX IF NOT EXISTS "recommendation_datasets_restores_dataset_id_idx" ON "recommendation_datasets"("restores_dataset_id");

-- 2. Node field editor: per-field provenance and the optimistic-concurrency counter. Both have constant defaults, so
--    existing rows and the currently deployed code (which never names these columns) are unaffected.
ALTER TABLE "recommendation_nodes" ADD COLUMN IF NOT EXISTS "field_provenance" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "recommendation_nodes" ADD COLUMN IF NOT EXISTS "edit_version" INTEGER NOT NULL DEFAULT 0;
