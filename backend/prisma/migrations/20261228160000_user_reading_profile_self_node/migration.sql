-- "This is me" self-node link on the member reading profile. Additive and idempotent (re-running is a no-op).
-- self_node_id is nullable (no backfill needed); the dismissed list defaults to empty, so the running code is unaffected.
ALTER TABLE "user_reading_profiles" ADD COLUMN IF NOT EXISTS "self_node_id" TEXT;
ALTER TABLE "user_reading_profiles" ADD COLUMN IF NOT EXISTS "self_node_dismissed_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX IF NOT EXISTS "user_reading_profiles_self_node_id_idx" ON "user_reading_profiles"("self_node_id");
DO $$ BEGIN
  ALTER TABLE "user_reading_profiles" ADD CONSTRAINT "user_reading_profiles_self_node_id_fkey"
    FOREIGN KEY ("self_node_id") REFERENCES "recommendation_nodes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
