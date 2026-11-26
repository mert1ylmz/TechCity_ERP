#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "[HATA] Node.js kurulu değil. Lütfen Node.js (v18+) kurun."
  exit 1
fi
echo "TechCity Direkt USB Yazıcı Köprüsü başlatılıyor (http://127.0.0.1:9191)..."
exec node server.mjs
