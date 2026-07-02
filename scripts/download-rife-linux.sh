#!/usr/bin/env bash
# Baixa rife-ncnn-vulkan para Linux (arm64 ou amd64) dentro do container/host.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="$(uname -m)"
case "$ARCH" in
  aarch64|arm64) ASSET="rife-ncnn-vulkan-20221029-ubuntu-arm64.zip" ;;
  x86_64|amd64) ASSET="rife-ncnn-vulkan-20221029-ubuntu.zip" ;;
  *)
    echo "Arquitetura não suportada para RIFE: $ARCH"
    exit 1
    ;;
esac

DEST="${RIFE_DIR:-$ROOT/tools/rife-ncnn-vulkan-linux}"
URL="https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/${ASSET}"

if [[ -x "$DEST/rife-ncnn-vulkan" ]]; then
  echo "RIFE já presente: $DEST"
  exit 0
fi

mkdir -p "$DEST"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Baixando $URL …"
curl -fsSL "$URL" -o "$TMP/rife.zip"
unzip -q "$TMP/rife.zip" -d "$TMP/extract"
BIN="$(find "$TMP/extract" -name rife-ncnn-vulkan -type f | head -1)"
MODELS="$(find "$TMP/extract" -maxdepth 1 -type d -name 'rife*' | head -1)"
cp "$BIN" "$DEST/"
chmod +x "$DEST/rife-ncnn-vulkan"
cp -R "$TMP/extract"/rife* "$DEST/" 2>/dev/null || true
echo "RIFE instalado em $DEST"
