#!/usr/bin/env bash
# Apply a new VoxPilot version on a server installed with deploy-ubuntu.sh.
# Run from the project root after the new code is in place (git pull, or a new release unpacked over it):
#   bash infrastructure/deployment/update-ubuntu.sh
# Backs up the database first; .env and data are left untouched.
set -euo pipefail
[ -f ecosystem.config.cjs ] || { echo "Run this from the VoxPilot project root."; exit 1; }
# shellcheck disable=SC1090
source "$HOME/.voxpilot/env"   # VoxPilot's private Node 22 + PM2 (written by deploy-ubuntu.sh)

get_env() { grep -E "^$1=" .env | head -1 | cut -d= -f2-; }
DB_URL=$(get_env DATABASE_URL)
PG_PORT=$(echo "$DB_URL" | sed -E 's#.*:([0-9]+)/[^/]*$#\1#')
API_PORT=$(get_env API_PORT || echo 4000)

mkdir -p ~/voxpilot-backups
BACKUP=~/voxpilot-backups/voxpilot-$(date +%Y%m%d-%H%M%S).sql.gz
sudo -u postgres pg_dump -p "$PG_PORT" voxpilot | gzip > "$BACKUP"
echo "✔ Database backup: $BACKUP"

npm ci --no-audit --no-fund
npm run build
npm run db:migrate
pm2 reload ecosystem.config.cjs --update-env
pm2 save

# The old API first finishes open requests and live calls (PM2 allows it up to 20 s), then the new one
# starts (about 6 s on a small server): wait up to 90 s.
healthy=0
for waited in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:${API_PORT}/health/ready" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 1
done
if [ "$healthy" = 1 ]; then echo "✔ Updated and healthy (API answered after ${waited} s)"; else echo "⚠ Health check failed after 90 s — see: vpm2 logs voxpilot-api"; fi
