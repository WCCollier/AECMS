#!/bin/sh
# Docker container startup script.
#
# Default (docker-compose / single-host): prepare the database on every start —
# migrations and seeds are idempotent (see db-prepare.sh).
#
# Cloud Run with a scale-to-zero database (Neon): the deploy workflow runs db-prepare.sh once
# before rolling out the revision and sets SKIP_STARTUP_DB_PREPARE=true, so a cold start never
# touches the database until the first real request.
set -e

if [ "$SKIP_STARTUP_DB_PREPARE" = "true" ]; then
  echo "[startup] SKIP_STARTUP_DB_PREPARE=true — database is prepared by the deploy pipeline."
else
  sh "$(dirname "$0")/db-prepare.sh"
fi

echo "[startup] Starting application..."
exec node dist/src/main
