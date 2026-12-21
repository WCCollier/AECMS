#!/bin/sh
# Database preparation: migrations, capability/default-settings sync, and (fresh DB only)
# sample content. All steps are idempotent.
#
# Cloud Run deploys run this ONCE from the GitHub Actions workflow, before the new revision
# is rolled out. Container start (docker-start.sh) runs it itself only when
# SKIP_STARTUP_DB_PREPARE is not "true" (docker-compose / single-host installs).
set -e

# Prisma advisory locking requires a persistent (non-pooled) connection.
# Neon's pooler URL contains '-pooler.' in the hostname; derive the direct URL
# by removing it so pg_advisory_lock works reliably during migrations.
# If DATABASE_URL is already a direct URL the substitution is a no-op.
MIGRATION_DATABASE_URL=$(echo "$DATABASE_URL" | sed 's/-pooler\././')

echo "[db-prepare] Running database migrations..."
DATABASE_URL="$MIGRATION_DATABASE_URL" node_modules/.bin/prisma migrate deploy

echo "[db-prepare] Syncing capabilities and default settings..."
node scripts/seed-minimal.js

echo "[db-prepare] Checking if sample content seed is needed..."
CAPS=$(node -e "
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const p = new PrismaClient({ adapter });
p.article.count()
  .then(n => { process.stdout.write(String(n)); return p.\$disconnect(); })
  .catch(() => { process.stdout.write('0'); });
")

if [ "$CAPS" = "0" ]; then
  echo "[db-prepare] No articles found — seeding sample draft content..."
  node scripts/seed-sample-content.js
else
  echo "[db-prepare] Content already exists (articles=${CAPS}) — skipping sample content seed."
fi
