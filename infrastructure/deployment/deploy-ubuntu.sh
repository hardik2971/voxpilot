#!/usr/bin/env bash
# VoxPilot install on Ubuntu 22.04 / 24.04 — also safe on a server that already hosts other sites:
#   * Node 22 + PM2 are installed privately in ~/.voxpilot (system Node and any existing PM2 are untouched)
#   * an existing PostgreSQL is reused (pgvector added for its version); otherwise PostgreSQL 16 is installed
#   * Nginx gets one extra site file for <domain>; other sites and the default site are left alone
#   * the API port is the first free port from 4000; the firewall is only adjusted if it is already active
#
# Run from the project root as a normal user with sudo rights (not root):
#   bash infrastructure/deployment/deploy-ubuntu.sh <domain> <your-email> [superadmin-email]
#
# Before running: point the domain's DNS at this server. Safe to re-run.
set -euo pipefail

DOMAIN=${1:?usage: deploy-ubuntu.sh <domain> <letsencrypt-email> [superadmin-email]}
LE_EMAIL=${2:?usage: deploy-ubuntu.sh <domain> <letsencrypt-email> [superadmin-email]}
ADMIN_EMAIL=${3:-$LE_EMAIL}
APP_DIR=$(pwd)
[ -f package.json ] && [ -f ecosystem.config.cjs ] || { echo "Run this from the VoxPilot project root."; exit 1; }
[ "$(id -u)" -ne 0 ] || { echo "Run as a normal sudo user, not root (PM2 runs under this user)."; exit 1; }

VP_HOME="$HOME/.voxpilot"
NODE_DIR="$VP_HOME/node"
export PM2_HOME="$HOME/.pm2-voxpilot"
export PATH="$NODE_DIR/bin:$PATH"

# Replace KEY=... in .env, or append it when missing.
set_env() {
  if grep -qE "^$1=" .env; then sed -i -E "s#^$1=.*#$1=$2#" .env; else echo "$1=$2" >> .env; fi
}
get_env() { grep -E "^$1=" .env | head -1 | cut -d= -f2-; }
port_busy() { ss -ltnH "( sport = :$1 )" | grep -q .; }

echo "==> System packages"
sudo apt-get update
sudo apt-get install -y curl ca-certificates gnupg nginx certbot openssl xz-utils postgresql-common

echo "==> PostgreSQL + pgvector"
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
EXISTING=$(pg_lsclusters -h 2>/dev/null | awk '$4=="online"{print $1" "$3; exit}' || true)
if [ -n "$EXISTING" ]; then
  PG_VER=${EXISTING%% *}
  PG_PORT=${EXISTING##* }
  echo "   Reusing the existing PostgreSQL ${PG_VER} on port ${PG_PORT}."
  [ "${PG_VER%%.*}" -ge 13 ] || { echo "PostgreSQL ${PG_VER} is too old for pgvector packages (need 13+)."; exit 1; }
  sudo apt-get install -y "postgresql-${PG_VER}-pgvector"
else
  sudo apt-get install -y postgresql-16 postgresql-16-pgvector
  PG_VER=16
  PG_PORT=$(pg_lsclusters -h | awk '$1=="16"{print $3; exit}')
fi
PSQL=(sudo -u postgres psql -p "$PG_PORT")

echo "==> Node.js 22 + PM2 (private to VoxPilot in $NODE_DIR)"
if ! "$NODE_DIR/bin/node" -v 2>/dev/null | grep -q '^v22'; then
  case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) echo "Unsupported CPU $(uname -m)"; exit 1 ;; esac
  TMP=$(mktemp -d)
  curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o "$TMP/SHASUMS256.txt"
  FILE=$(grep -oE "node-v22\.[0-9.]+-linux-${ARCH}\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/${FILE}" -o "$TMP/$FILE"
  (cd "$TMP" && grep " ${FILE}\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  tar -xJf "$TMP/$FILE" -C "$NODE_DIR" --strip-components=1
  rm -rf "$TMP"
fi
node -v
command -v pm2 >/dev/null 2>&1 && [[ "$(command -v pm2)" == "$NODE_DIR"* ]] || npm install -g pm2
mkdir -p "$VP_HOME"
cat > "$VP_HOME/env" <<EOF
# Source this to use VoxPilot's Node/PM2:  source ~/.voxpilot/env
export PATH="$NODE_DIR/bin:\$PATH"
export PM2_HOME="$PM2_HOME"
EOF
grep -q 'alias vpm2=' "$HOME/.bashrc" 2>/dev/null \
  || echo "alias vpm2='PATH=$NODE_DIR/bin:\$PATH PM2_HOME=$PM2_HOME pm2'   # VoxPilot's PM2" >> "$HOME/.bashrc"

echo "==> Configuration (.env)"
npm ci --no-audit --no-fund
npm run setup   # creates .env with strong random secrets; never overwrites an existing one

# API port: keep it on re-runs, otherwise take the first free port from 4000.
if pm2 describe voxpilot-api >/dev/null 2>&1 && [ -n "$(get_env API_PORT || true)" ]; then
  API_PORT=$(get_env API_PORT)
else
  API_PORT=4000
  while port_busy "$API_PORT"; do API_PORT=$((API_PORT + 1)); done
fi
echo "   API port: ${API_PORT}"

DB_URL=$(get_env DATABASE_URL || true)
if [[ "$DB_URL" != postgresql://voxpilot:* ]]; then
  DB_PASS=$(openssl rand -hex 24)
else
  DB_PASS=$(echo "$DB_URL" | sed -E 's#postgresql://voxpilot:([^@]+)@.*#\1#')
fi
DB_URL="postgresql://voxpilot:${DB_PASS}@127.0.0.1:${PG_PORT}/voxpilot"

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
set_env API_PORT "$API_PORT"
set_env DATABASE_URL "$DB_URL"
set_env SERVE_WEB true
set_env RUN_WORKER_IN_PROCESS false
set_env CALL_SIMULATOR false
set_env SANDBOX_PAYMENTS false
chmod 600 .env

echo "==> Database"
"${PSQL[@]}" -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'voxpilot') THEN
    CREATE ROLE voxpilot LOGIN PASSWORD '${DB_PASS}';
  ELSE
    ALTER ROLE voxpilot WITH LOGIN PASSWORD '${DB_PASS}';
  END IF;
END \$\$;
SQL
"${PSQL[@]}" -tAc "SELECT 1 FROM pg_database WHERE datname='voxpilot'" | grep -q 1 \
  || "${PSQL[@]}" -v ON_ERROR_STOP=1 -c "CREATE DATABASE voxpilot OWNER voxpilot;"
"${PSQL[@]}" -v ON_ERROR_STOP=1 -d voxpilot -c "CREATE EXTENSION IF NOT EXISTS vector;"

echo "==> Build + migrate"
npm run build
npm run db:migrate

echo "==> Firewall"
if sudo ufw status 2>/dev/null | grep -q "Status: active"; then
  sudo ufw allow 'Nginx Full'
else
  echo "   UFW is not active — leaving the firewall unchanged (ports 80/443 must be reachable)."
fi

echo "==> HTTPS certificate + Nginx site for ${DOMAIN}"
sudo mkdir -p /var/www/certbot
sudo cp infrastructure/nginx/voxpilot-proxy.conf /etc/nginx/snippets/voxpilot-proxy.conf
if ! sudo test -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem"; then
  # Temporary HTTP-only site so Let's Encrypt can verify the domain before the HTTPS config exists.
  echo "server { listen 80; listen [::]:80; server_name ${DOMAIN}; location /.well-known/acme-challenge/ { root /var/www/certbot; } location / { return 200 'VoxPilot is being installed'; } }" \
    | sudo tee /etc/nginx/sites-available/voxpilot >/dev/null
  sudo ln -sf /etc/nginx/sites-available/voxpilot /etc/nginx/sites-enabled/voxpilot
  sudo nginx -t && sudo systemctl reload nginx
  sudo certbot certonly --webroot -w /var/www/certbot -d "${DOMAIN}" --non-interactive --agree-tos -m "${LE_EMAIL}"
fi
sudo cp infrastructure/nginx/voxpilot.conf /etc/nginx/sites-available/voxpilot
sudo sed -i -e "s/your-domain.com/${DOMAIN}/g" -e "s#127.0.0.1:4000#127.0.0.1:${API_PORT}#g" /etc/nginx/sites-available/voxpilot
sudo ln -sf /etc/nginx/sites-available/voxpilot /etc/nginx/sites-enabled/voxpilot
sudo nginx -t && sudo systemctl reload nginx
sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy
echo -e '#!/bin/sh\nsystemctl reload nginx' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh >/dev/null
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

echo "==> Start (PM2, own daemon in $PM2_HOME)"
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save
sudo env PATH="$PATH" PM2_HOME="$PM2_HOME" "$(command -v pm2)" startup systemd -u "$USER" --service-name pm2-voxpilot >/dev/null

sleep 5
curl -fsS "http://127.0.0.1:${API_PORT}/health/ready" >/dev/null && echo "✔ API is healthy" || echo "⚠ API health check failed — see: vpm2 logs voxpilot-api"

echo
echo "✔ VoxPilot server is live at https://${DOMAIN}  (web app: $(get_env APP_URL))"
echo "  Super Admin login: ${ADMIN_EMAIL}"
if [ -n "$NEW_ADMIN_PASS" ]; then
  echo "  Super Admin password: ${NEW_ADMIN_PASS}"
  echo "  (Shown once. It is also in .env as SEED_SUPERADMIN_PASSWORD — sign in, change it, then delete that line.)"
fi
echo "  Manage it with:  vpm2 status | vpm2 logs | vpm2 restart all   (open a new shell first)"
