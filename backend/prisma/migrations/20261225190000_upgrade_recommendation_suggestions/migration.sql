-- Additive upgrade of recommendation_suggestions for the pointer-only suggestion pipeline.
-- Old columns (node_id, node_name, suggested_url, note) stay; legacy rows keep working.
ALTER TABLE "recommendation_suggestions" ALTER COLUMN "node_id" DROP NOT NULL;
ALTER TABLE "recommendation_suggestions" ALTER COLUMN "status" SET DEFAULT 'pending';

ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "book_title" TEXT;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "author_name" TEXT;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "recommended_by" TEXT;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "reference_url" TEXT;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "normalized_url" TEXT;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "matched_anchor_node_id" TEXT;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "triage_reason" TEXT;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "triaged_at" TIMESTAMP(3);
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "applied_in_wave" INTEGER;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "resulting_edge_id" TEXT;

CREATE INDEX IF NOT EXISTS "recommendation_suggestions_normalized_url_idx" ON "recommendation_suggestions" ("normalized_url");
