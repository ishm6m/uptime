#!/bin/sh
# Write .env with fresh secrets. Usage: sh scripts/setup.sh [https://uptime.example.com]
set -eu
cd "$(dirname "$0")/.."
if [ -e .env ]; then
  echo ".env already exists. Nothing was changed: a new encryption key would make stored credentials unreadable." >&2
  exit 1
fi
url=${1:-http://localhost:3000}
case $url in
  https://*) hops=1 ;; # https comes from a reverse proxy in front
  http://*) hops=0 ;;
  *) echo "The address must start with https:// or http://" >&2; exit 1 ;;
esac
key=$(openssl rand -base64 32)
password=$(openssl rand -hex 24) # hex: it becomes part of a URL
umask 077
sed -e "s|^UPTIME_PUBLIC_URL=.*|UPTIME_PUBLIC_URL=$url|" \
  -e "s|^UPTIME_ENCRYPTION_KEY=.*|UPTIME_ENCRYPTION_KEY=$key|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$password|" \
  -e "s|^UPTIME_TRUSTED_PROXY_HOPS=.*|UPTIME_TRUSTED_PROXY_HOPS=$hops|" .env.example > .env
echo "Wrote .env for $url. Keep a copy of UPTIME_ENCRYPTION_KEY somewhere safe, then run: docker compose up -d --build"
