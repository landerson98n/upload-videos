#!/usr/bin/env bash
# Baixa dependências de runtime (parquets HF, RIFE opcional).
set -euo pipefail

cd /app
echo "=== Docker setup — prefetch ==="

mkdir -p "${DATA_DIR:-./data}/zips" \
  "${HF_CACHE_DIR:-./hf_cache}" \
  "${EXTEND_CACHE_DIR:-./.extend_cache}"

echo "[1/2] Parquets Hugging Face (OpenVid-1M)…"
node -e "
require('dotenv').config();
const { ensureParquetCache } = require('./lib/phases/hf');
ensureParquetCache().then(n => console.log('Parquets OK:', n)).catch(e => { console.error(e); process.exit(1); });
"

if [[ "${EXTEND_METHOD:-ffmpeg}" == "rife" ]]; then
  echo "[2/2] RIFE ncnn (linux arm64)…"
  bash scripts/download-rife-linux.sh
else
  echo "[2/2] RIFE ignorado (EXTEND_METHOD=${EXTEND_METHOD:-ffmpeg})"
fi

echo "Setup concluído."
