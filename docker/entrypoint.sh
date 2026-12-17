#!/bin/bash
set -euo pipefail

# BnF Corpus Research — app container entrypoint.
#
# 1. Wait for Postgres (the bundled StatefulSet may still be starting).
# 2. Apply Prisma migrations. better-auth's tables (User/Session/Account/
#    Verification) live in the same Prisma schema, so a single
#    `prisma migrate deploy` covers the entire schema — no separate
#    better-auth migration step.
# 3. Start the Next.js standalone server.

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "[entrypoint] ERROR: DATABASE_URL is not set" >&2
  exit 1
fi

# Parse host + port out of DATABASE_URL for pg_isready.
# Expected: postgres://user:pass@host:port/db  (postgresql:// also accepted)
pg_host=$(echo "$DATABASE_URL" | sed -E 's|.*@([^:/]+).*|\1|')
pg_port=$(echo "$DATABASE_URL" | sed -nE 's|.*@[^:/]+:([0-9]+).*|\1|p')
pg_port=${pg_port:-5432}

# Bounded wait, worst case against a host that answers nothing (a silent TCP
# server or a dropped-packet route):
#   PG_MAX_ATTEMPTS x PG_CONNECT_TIMEOUT_S + (PG_MAX_ATTEMPTS - 1) x PG_RETRY_SLEEP_S
#   = 60 x 2 s + 59 x 1 s = 179 s.
# PG_CONNECT_TIMEOUT_S is 2, not 1: libpq raises any connect_timeout below 2 s to
# 2 s, so a smaller figure would only make this arithmetic lie. A refused port
# answers at once and costs about the sleep alone. The chart's startupProbe window
# (300 s) minus this wait is what the migrations get.
PG_MAX_ATTEMPTS=60
PG_RETRY_SLEEP_S=1
PG_CONNECT_TIMEOUT_S=2

echo "[entrypoint] Waiting for Postgres at ${pg_host}:${pg_port}..."
attempts=0
until pg_isready -h "$pg_host" -p "$pg_port" -t "$PG_CONNECT_TIMEOUT_S" -q; do
  attempts=$((attempts + 1))
  if [[ $attempts -ge $PG_MAX_ATTEMPTS ]]; then
    echo "[entrypoint] ERROR: Postgres not ready after ${attempts} attempts" >&2
    exit 1
  fi
  sleep "$PG_RETRY_SLEEP_S"
done
echo "[entrypoint] Postgres is ready."

echo "[entrypoint] Applying Prisma migrations..."
node /app/node_modules/.bin/prisma migrate deploy

echo "[entrypoint] Starting Next.js server..."
exec node /app/server.js
