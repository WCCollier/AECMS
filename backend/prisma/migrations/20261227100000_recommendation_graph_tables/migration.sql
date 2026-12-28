-- PR 0: relational recommendations graph (additive only; idempotent)
CREATE TABLE IF NOT EXISTS "recommendation_nodes" (
  "id" TEXT NOT NULL,
  "slug" VARCHAR(120) NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "author_name" TEXT, "publisher" TEXT, "genre" TEXT,
  "indie_status" VARCHAR(20) NOT NULL DEFAULT 'unknown',
  "hop" INTEGER NOT NULL DEFAULT 0,
  "url" VARCHAR(2048), "public_note" VARCHAR(300),
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "match_key" VARCHAR(400) NOT NULL,
  "is_seed" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(12) NOT NULL DEFAULT 'active',
  "merged_into_id" TEXT,
  "first_wave" INTEGER NOT NULL, "last_wave" INTEGER NOT NULL,
  "archived_in_wave" INTEGER, "archived_at" TIMESTAMP(3), "merged_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "recommendation_nodes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_nodes_kind_chk" CHECK ("kind" IN ('reviewer','author','book')),
  CONSTRAINT "recommendation_nodes_status_chk" CHECK ("status" IN ('active','archived','merged')),
  CONSTRAINT "recommendation_nodes_merge_chk" CHECK (("status" = 'merged') = ("merged_into_id" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "recommendation_nodes_slug_key" ON "recommendation_nodes"("slug");
CREATE INDEX IF NOT EXISTS "recommendation_nodes_status_kind_idx" ON "recommendation_nodes"("status","kind");
CREATE INDEX IF NOT EXISTS "recommendation_nodes_match_key_idx" ON "recommendation_nodes"("match_key");
CREATE INDEX IF NOT EXISTS "recommendation_nodes_merged_into_id_idx" ON "recommendation_nodes"("merged_into_id");
DO $$ BEGIN
  ALTER TABLE "recommendation_nodes" ADD CONSTRAINT "recommendation_nodes_merged_into_id_fkey"
    FOREIGN KEY ("merged_into_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "recommendation_node_slug_aliases" (
  "slug" VARCHAR(120) NOT NULL, "node_id" TEXT NOT NULL, "retired_in_wave" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_node_slug_aliases_pkey" PRIMARY KEY ("slug"),
  CONSTRAINT "recommendation_node_slug_aliases_node_id_fkey" FOREIGN KEY ("node_id")
    REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE INDEX IF NOT EXISTS "recommendation_node_slug_aliases_node_id_idx" ON "recommendation_node_slug_aliases"("node_id");

CREATE TABLE IF NOT EXISTS "recommendation_identifiers" (
  "id" TEXT NOT NULL, "node_id" TEXT NOT NULL, "kind" VARCHAR(24) NOT NULL,
  "value_norm" VARCHAR(200) NOT NULL, "value_raw" VARCHAR(200),
  "source" VARCHAR(16) NOT NULL DEFAULT 'dataset', "created_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_identifiers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_identifiers_node_id_fkey" FOREIGN KEY ("node_id")
    REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS "recommendation_identifiers_node_kind_value_key" ON "recommendation_identifiers"("node_id","kind","value_norm");
CREATE INDEX IF NOT EXISTS "recommendation_identifiers_kind_value_norm_idx" ON "recommendation_identifiers"("kind","value_norm");

CREATE TABLE IF NOT EXISTS "recommendation_edges" (
  "id" TEXT NOT NULL, "evidence_key" VARCHAR(64) NOT NULL, "public_id" VARCHAR(100) NOT NULL,
  "source_node_id" TEXT NOT NULL, "target_node_id" TEXT NOT NULL,
  "relation" VARCHAR(24) NOT NULL, "edge_type" VARCHAR(24) NOT NULL,
  "platform" TEXT, "source_url" VARCHAR(2048) NOT NULL, "source_url_key" VARCHAR(2048) NOT NULL,
  "archive_url" VARCHAR(2048), "source_status" VARCHAR(20), "date_found" TEXT NOT NULL,
  "public_note" VARCHAR(300), "metadata" JSONB NOT NULL DEFAULT '{}',
  "sort_order" INTEGER NOT NULL DEFAULT 0, "status" VARCHAR(12) NOT NULL DEFAULT 'active',
  "first_wave" INTEGER NOT NULL, "last_wave" INTEGER NOT NULL, "retired_in_wave" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "recommendation_edges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_edges_status_chk" CHECK ("status" IN ('active','retired')),
  CONSTRAINT "recommendation_edges_source_fkey" FOREIGN KEY ("source_node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "recommendation_edges_target_fkey" FOREIGN KEY ("target_node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS "recommendation_edges_evidence_key_key" ON "recommendation_edges"("evidence_key");
CREATE INDEX IF NOT EXISTS "recommendation_edges_public_id_idx" ON "recommendation_edges"("public_id");
CREATE INDEX IF NOT EXISTS "recommendation_edges_target_status_idx" ON "recommendation_edges"("target_node_id","status");
CREATE INDEX IF NOT EXISTS "recommendation_edges_source_status_idx" ON "recommendation_edges"("source_node_id","status");

CREATE TABLE IF NOT EXISTS "recommendation_shortlist_groups" (
  "id" TEXT NOT NULL, "reader_type" VARCHAR(200) NOT NULL, "blurb" VARCHAR(300),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "recommendation_shortlist_groups_pkey" PRIMARY KEY ("id"));
-- NOTE: shortlist rows are a per-publish snapshot (deleted and recreated). No table may FK them.
CREATE TABLE IF NOT EXISTS "recommendation_shortlist_items" (
  "id" TEXT NOT NULL, "group_id" TEXT NOT NULL, "node_id" TEXT NOT NULL,
  "why" VARCHAR(300) NOT NULL, "quote" VARCHAR(500), "source_url" VARCHAR(2048),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "recommendation_shortlist_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_shortlist_items_group_fkey" FOREIGN KEY ("group_id") REFERENCES "recommendation_shortlist_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "recommendation_shortlist_items_node_fkey" FOREIGN KEY ("node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE INDEX IF NOT EXISTS "recommendation_shortlist_items_group_id_idx" ON "recommendation_shortlist_items"("group_id");
CREATE INDEX IF NOT EXISTS "recommendation_shortlist_items_node_id_idx" ON "recommendation_shortlist_items"("node_id");

CREATE TABLE IF NOT EXISTS "recommendation_published_graph" (
  "key" VARCHAR(24) NOT NULL, "dataset_id" TEXT, "wave" INTEGER, "etag" VARCHAR(64) NOT NULL,
  "body" JSONB NOT NULL, "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_published_graph_pkey" PRIMARY KEY ("key"));

ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "applied_at" TIMESTAMP(3);
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "import_plan" JSONB;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "import_report" JSONB;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "matched_anchor_ref" TEXT;
DO $$ BEGIN
  ALTER TABLE "recommendation_suggestions" ADD CONSTRAINT "recommendation_suggestions_matched_anchor_ref_fkey"
    FOREIGN KEY ("matched_anchor_ref") REFERENCES "recommendation_nodes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
