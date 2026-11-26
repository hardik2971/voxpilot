#!/usr/bin/env bash
# One-time VoxPilot install on a fresh Ubuntu 22.04 / 24.04 server:
#   Node 22 + PostgreSQL 16 + pgvector + Nginx + Let's Encrypt + PM2.
#
# Run from the project root as a normal user with sudo rights (not root):
#   bash infrastructure/deployment/deploy-ubuntu.sh <domain> <your-email> [superadmin-email]
#
# Before running: point the domain's DNS A record at this server's public IP.
# Safe to re-run: the database password and Super Admin password are regenerated
# only if they are not already set in .env.
set -euo pipefail

DOMAIN=${1:?usage: deploy-ubuntu.sh <domain> <letsencrypt-email> [superadmin-email]}
LE_EMAIL=${2:?usage: deploy-ubuntu.sh <domain> <letsencrypt-email> [superadmin-email]}
ADMIN_EMAIL=${3:-$LE_EMAIL}
APP_DIR=$(pwd)
[ -f package.json ] && [ -f ecosystem.config.cjs ] || { echo "Run this from the VoxPilot project root."; exit 1; }
[ "$(id -u)" -ne 0 ] || { echo "Run as a normal sudo user, not root (PM2 runs under this user)."; exit 1; }

# Replace KEY=... in .env, or append it when missing.
set_env() {
  if grep -qE "^$1=" .env; then sed -i -E "s#^$1=.*#$1=$2#" .env; else echo "$1=$2" >> .env; fi
}
get_env() { grep -E "^$1=" .env | head -1 | cut -d= -f2-; }

echo "==> System packages"
sudo apt-get update
sudo apt-get install -y curl ca-certificates gnupg nginx certbot openssl ufw postgresql-common

echo "==> PostgreSQL 16 + pgvector (official PostgreSQL apt repository)"
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt-get install -y postgresql-16 postgresql-16-pgvector

echo "==> Node.js 22 + PM2"
if ! node -v 2>/dev/null | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo npm install -g pm2

echo "==> Configuration (.env)"
npm ci --no-audit --no-fund
npm run setup   # creates .env with strong random secrets; never overwrites an existing one

DB_URL=$(get_env DATABASE_URL || true)
if [[ "$DB_URL" != postgresql://voxpilot:* ]]; then
  DB_PASS=$(openssl rand -hex 24)
  DB_URL="postgresql://voxpilot:${DB_PASS}@127.0.0.1:5432/voxpilot"
else
  DB_PASS=$(echo "$DB_URL" | sed -E 's#postgresql://voxpilot:([^@]+)@.*#\1#')
fi

ADMIN_PASS=$(get_env SEED_SUPERADMIN_PASSWORD || true)
NEW_ADMIN_PASS=""
if [ -z "$ADMIN_PASS" ] || [ "$ADMIN_PASS" = "SuperAdmin@123" ]; then
  NEW_ADMIN_PASS="$(openssl rand -base64 18 | tr -d '/+=')Aa1!"
  set_env SEED_SUPERADMIN_PASSWORD "$NEW_ADMIN_PASS"
fi
set_env SEED_SUPERADMIN_EMAIL "$ADMIN_EMAIL"
set_env NODE_ENV production
# Keep APP_URL / API_URL when .env already names a real HTTPS site (e.g. the web app on Firebase Hosting);
# providers (Twilio, Plivo, payments, WhatsApp) always call this server directly.
for k in APP_URL API_URL; do
  v=$(get_env "$k" || true)
  if [[ "$v" != https://* || "$v" == *your-domain.com* ]]; then set_env "$k" "https://${DOMAIN}"; fi
done
set_env PUBLIC_WEBHOOK_BASE_URL "https://${DOMAIN}"
set_env DATABASE_URL "$DB_URL"
set_env SERVE_WEB true
set_env RUN_WORKER_IN_PROCESS false
set_env CALL_SIMULATOR false
set_env SANDBOX_PAYMENTS false
chmod 600 .env

echo "==> Database"
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'voxpilot') THEN
    CREATE ROLE voxpilot LOGIN PASSWORD '${DB_PASS}';
  ELSE
    ALTER ROLE voxpilot WITH LOGIN PASSWORD '${DB_PASS}';
  END IF;
END \$\$;
SQL
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='voxpilot'" | grep -q 1 \
  || sudo -u postgres createdb -O voxpilot voxpilot
sudo -u postgres psql -v ON_ERROR_STOP=1 -d voxpilot -c "CREATE EXTENSION IF NOT EXISTS vector;"

echo "==> Build + migrate"
npm run build
npm run db:migrate

echo "==> Firewall"
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw --force enable

echo "==> HTTPS certificate"
sudo mkdir -p /var/www/certbot
sudo cp infrastructure/nginx/voxpilot-proxy.conf /etc/nginx/snippets/voxpilot-proxy.conf
sudo rm -f /etc/nginx/sites-enabled/default
if [ ! -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
  # Temporary HTTP-only site so Let's Encrypt can verify the domain before the HTTPS config exists.
  echo "server { listen 80; server_name ${DOMAIN}; location /.well-known/acme-challenge/ { root /var/www/certbot; } location / { return 200 'VoxPilot is being installed'; } }" \
    | sudo tee /etc/nginx/sites-available/voxpilot >/dev/null
  sudo ln -sf /etc/nginx/sites-available/voxpilot /etc/nginx/sites-enabled/voxpilot
  sudo nginx -t && sudo systemctl reload nginx
  sudo certbot certonly --webroot -w /var/www/certbot -d "${DOMAIN}" --non-interactive --agree-tos -m "${LE_EMAIL}"
fi
sudo cp infrastructure/nginx/voxpilot.conf /etc/nginx/sites-available/voxpilot
sudo sed -i "s/your-domain.com/${DOMAIN}/g" /etc/nginx/sites-available/voxpilot
sudo ln -sf /etc/nginx/sites-available/voxpilot /etc/nginx/sites-enabled/voxpilot
sudo nginx -t && sudo systemctl reload nginx
# Reload Nginx after every automatic renewal so it picks up the new certificate.
echo -e '#!/bin/sh\nsystemctl reload nginx' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh >/dev/null
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

echo "==> Start (PM2)"
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save
sudo env PATH="$PATH:/usr/bin" "$(command -v pm2)" startup systemd -u "$USER" --hp "$HOME" >/dev/null

sleep 5
curl -fsS "http://127.0.0.1:4000/health/ready" >/dev/null && echo "✔ API is healthy" || echo "⚠ API health check failed — see: pm2 logs voxpilot-api"

echo
echo "✔ VoxPilot is live at https://${DOMAIN}"
echo "  Super Admin login: ${ADMIN_EMAIL}"
if [ -n "$NEW_ADMIN_PASS" ]; then
  echo "  Super Admin password: ${NEW_ADMIN_PASS}"
  echo "  (Shown once. It is also in .env as SEED_SUPERADMIN_PASSWORD — sign in, change it, then delete that line.)"
fi
echo "  Next: add your provider keys to ${APP_DIR}/.env (or in Super Admin → Providers & Keys), then: pm2 restart all"
