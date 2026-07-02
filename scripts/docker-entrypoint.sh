#!/usr/bin/env bash
set -euo pipefail

cd /app
mkdir -p "${DATA_DIR:-./data}" "${ZIPS_DIR:-./data/zips}" \
  "${HF_CACHE_DIR:-./hf_cache}" \
  "${EXTEND_CACHE_DIR:-./.extend_cache}" \
  "${CONVERT_CACHE_DIR:-./.convert_cache}"

if [[ -n "${PIPELINE_DB_PATH:-}" ]]; then
  mkdir -p "$(dirname "$PIPELINE_DB_PATH")"
fi

exec "$@"
