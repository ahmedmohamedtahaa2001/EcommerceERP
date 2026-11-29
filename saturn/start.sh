#!/usr/bin/env bash
# One command to run SATURN locally: ./start.sh
# Starts Postgres/Redis/Mailpit, prepares the database, runs the API and the
# console, and opens the browser. Press Ctrl+C to stop everything.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\033[1;32m▶ %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

command -v node >/dev/null || die "Node.js 20+ is required."
command -v docker >/dev/null || die "Docker is required."
command -v pnpm >/dev/null || { say "Enabling pnpm"; corepack enable pnpm; }
if ! docker info >/dev/null 2>&1; then
  say "Starting Docker Desktop"
  open -a Docker 2>/dev/null || die "Docker is not running. Start Docker Desktop and try again."
  for _ in $(seq 1 90); do docker info >/dev/null 2>&1 && break; sleep 2; done
  docker info >/dev/null 2>&1 || die "Docker did not start in time. Start Docker Desktop and try again."
fi

[ -d node_modules ] || { say "Installing dependencies"; pnpm install; }
[ -f .env ] || { say "Creating .env from .env.example"; cp .env.example .env; }

set -a; . ./.env; set +a
export DATABASE_URL="${DATABASE_URL:-postgres://saturn:saturn@localhost:5432/saturn}"

old=$(docker ps -q --filter "name=^ops-hub-")
if [ -n "$old" ]; then
  say "Stopping old ops-hub containers that hold the same ports (data is kept)"
  docker stop $old >/dev/null
fi

say "Starting Postgres, Redis and Mailpit"
docker compose up -d --wait
# On first start Postgres runs a temporary init server; wait for real TCP access.
for _ in $(seq 1 60); do
  docker compose exec -T postgres pg_isready -h 127.0.0.1 -U saturn >/dev/null 2>&1 && break
  sleep 1
done

say "Applying database migrations"
pnpm --silent db:migrate:operix

say "Making sure the demo owner exists"
BOOTSTRAP_BUSINESS_NAME="Demo Brand" \
BOOTSTRAP_EMAIL=owner@saturn.local \
BOOTSTRAP_PASSWORD=saturn-demo-password \
  pnpm --silent --filter @saturn/api bootstrap:owner >/dev/null 2>&1 \
  && say "Demo owner created" || say "Demo owner already exists"

cleanup() { say "Stopping SATURN"; kill 0 2>/dev/null || true; }
trap cleanup INT TERM EXIT

say "Starting the API (http://localhost:3001) and the console (http://localhost:5173)"
pnpm dev:api &
pnpm dev:web &

for _ in $(seq 1 60); do
  curl -s -o /dev/null http://localhost:5173 && break
  sleep 1
done

URL=http://localhost:5173
if command -v open >/dev/null; then open "$URL"; elif command -v xdg-open >/dev/null; then xdg-open "$URL"; fi
say "SATURN is running at $URL. Sign in with owner@saturn.local / saturn-demo-password"
say "Press Ctrl+C to stop."
wait
