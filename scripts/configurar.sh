#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
umask 077
if [[ -e .env ]]; then
  echo 'Se conserva el archivo .env existente.'
  exit 0
fi
tmp=$(mktemp .env.XXXXXX)
trap 'rm -f "$tmp"' EXIT
while IFS= read -r line || [[ -n $line ]]; do
  case "$line" in
    POSTGRES_PASSWORD=|APP_PASSWORD=|PGADMIN_DEFAULT_PASSWORD=|JUPYTER_TOKEN=)
      printf '%s%s\n' "$line" "$(openssl rand -hex 24)" ;;
    *) printf '%s\n' "$line" ;;
  esac
done < .env.example > "$tmp"
ln "$tmp" .env 2>/dev/null || mv -n "$tmp" .env
chmod 600 .env 2>/dev/null || true
echo 'Se creó .env con credenciales locales.'
