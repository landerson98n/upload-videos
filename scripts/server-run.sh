#!/usr/bin/env bash
# Executa o pipeline em modo servidor (ingest + processamento contínuo).
# Uso com systemd, cron ou screen/tmux.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
cd "$ROOT"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

LOG_DIR="${LOG_DIR:-./logs}"
mkdir -p "$LOG_DIR" data/zips

LOG_FILE="$LOG_DIR/pipeline-$(date +%Y%m%d).log"

echo "[$(date -Iseconds)] Iniciando pipeline servidor" | tee -a "$LOG_FILE"

exec node pipeline.js server "$@" 2>&1 | tee -a "$LOG_FILE"
