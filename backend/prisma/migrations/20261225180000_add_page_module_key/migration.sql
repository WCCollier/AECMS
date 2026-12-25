-- Additive: nullable column + partial unique index (each module mounts at most once).
ALTER TABLE "pages" ADD COLUMN IF NOT EXISTS "module_key" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "pages_module_key_key"
  ON "pages" ("module_key")
  WHERE "module_key" IS NOT NULL AND "deleted_at" IS NULL;
