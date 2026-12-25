-- FR-022: indie recommendations graph (additive only)
CREATE TABLE IF NOT EXISTS "recommendation_datasets" (
    "id" TEXT NOT NULL,
    "wave" INTEGER NOT NULL,
    "generated_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "payload" JSONB NOT NULL,
    "stats" JSONB,
    "created_by" TEXT,
    "published_by" TEXT,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recommendation_datasets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "recommendation_suggestions" (
    "id" TEXT NOT NULL,
    "node_id" TEXT NOT NULL,
    "node_name" TEXT,
    "suggested_url" TEXT,
    "note" TEXT,
    "ip_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recommendation_suggestions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "recommendation_datasets_status_published_at_idx" ON "recommendation_datasets"("status", "published_at");
CREATE INDEX IF NOT EXISTS "recommendation_suggestions_status_created_at_idx" ON "recommendation_suggestions"("status", "created_at");
