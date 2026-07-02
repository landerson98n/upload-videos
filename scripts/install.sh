#!/usr/bin/env bash
# Instala dependências do sistema para o pipeline OpenVid no servidor Linux.
set -euo pipefail

echo "=== OpenVid Pipeline — instalação ==="

if command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update
  sudo apt-get install -y curl wget unzip ffmpeg build-essential python3
elif command -v yum >/dev/null 2>&1; then
  sudo yum install -y curl wget unzip ffmpeg gcc-c++ make python3
elif command -v brew >/dev/null 2>&1; then
  brew install wget ffmpeg
else
  echo "Instale manualmente: node>=18, wget, unzip, ffmpeg"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js não encontrado. Instale Node >= 18: https://nodejs.org/"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
cd "$ROOT"

npm ci 2>/dev/null || npm install

mkdir -p data/zips hf_cache .rife_cache .convert_cache

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Crie/edite .env com suas credenciais antes de rodar o pipeline."
fi

echo ""
echo "Verificando ferramentas:"
command -v node && node -v
command -v wget && wget --version | head -1
command -v unzip && unzip -v | head -1
command -v ffmpeg && ffmpeg -version | head -1
command -v ffprobe && ffprobe -version | head -1

echo ""
echo "Pronto. Para iniciar em produção:"
echo "  cp .env.example .env   # configure credenciais"
echo "  node pipeline.js server"
echo "  # ou: bash scripts/server-run.sh"
