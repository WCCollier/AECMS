-- Sing-Along module page. Purely additive and idempotent.

CREATE TABLE IF NOT EXISTS "sing_along_songs" (
    "id" TEXT NOT NULL,
    "slug" VARCHAR(160) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "subtitle" VARCHAR(255),
    "attribution" TEXT,
    "key_signature" VARCHAR(64),
    "time_signature" VARCHAR(32),
    "default_bpm" INTEGER NOT NULL DEFAULT 100,
    "status" VARCHAR(32) NOT NULL DEFAULT 'draft',
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "schema_version" INTEGER NOT NULL DEFAULT 1,
    "timing_data" JSONB NOT NULL,
    "lyrics_tracks" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "sing_along_songs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "sing_along_song_tags" (
    "song_id" TEXT NOT NULL,
    "tag_id" TEXT NOT NULL,

    CONSTRAINT "sing_along_song_tags_pkey" PRIMARY KEY ("song_id","tag_id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sing_along_songs_slug_key" ON "sing_along_songs"("slug");
CREATE INDEX IF NOT EXISTS "sing_along_songs_status_idx" ON "sing_along_songs"("status");
CREATE INDEX IF NOT EXISTS "sing_along_songs_display_order_idx" ON "sing_along_songs"("display_order");
CREATE INDEX IF NOT EXISTS "sing_along_songs_deleted_at_idx" ON "sing_along_songs"("deleted_at");
CREATE INDEX IF NOT EXISTS "sing_along_song_tags_tag_id_idx" ON "sing_along_song_tags"("tag_id");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sing_along_song_tags_song_id_fkey') THEN
    ALTER TABLE "sing_along_song_tags" ADD CONSTRAINT "sing_along_song_tags_song_id_fkey"
      FOREIGN KEY ("song_id") REFERENCES "sing_along_songs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sing_along_song_tags_tag_id_fkey') THEN
    ALTER TABLE "sing_along_song_tags" ADD CONSTRAINT "sing_along_song_tags_tag_id_fkey"
      FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
