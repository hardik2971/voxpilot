#!/usr/bin/env bash
# Apply a new VoxPilot version on a server installed with deploy-ubuntu.sh.
# Run from the project root after the new code is in place (git pull, or a new release unpacked over it):
#   bash infrastructure/deployment/update-ubuntu.sh
# Backs up the database first; .env and data are left untouched.
set -euo pipefail
[ -f ecosystem.config.cjs ] || { echo "Run this from the VoxPilot project root."; exit 1; }

mkdir -p ~/voxpilot-backups
BACKUP=~/voxpilot-backups/voxpilot-$(date +%Y%m%d-%H%M%S).sql.gz
sudo -u postgres pg_dump voxpilot | gzip > "$BACKUP"
echo "✔ Database backup: $BACKUP"

npm ci --no-audit --no-fund
npm run build
npm run db:migrate
pm2 reload ecosystem.config.cjs --update-env
pm2 save

sleep 5
curl -fsS "http://127.0.0.1:4000/health/ready" >/dev/null && echo "✔ Updated and healthy" || echo "⚠ Health check failed — see: pm2 logs voxpilot-api"
