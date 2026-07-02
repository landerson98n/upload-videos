#!/usr/bin/env bash
# RIFE frame interpolation: ~2.67s → 10s (64→240 frames @ 24fps)
# Uso: ./generate-rife.sh [caminho/origem.mp4]

set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="${1:-$ROOT/source.mp4}"
RIFE_DIR="$ROOT/tools/rife-ncnn-vulkan-20221029-macos"
RIFE="$RIFE_DIR/rife-ncnn-vulkan"
WORK="$ROOT/rife_work"
OUT="$ROOT/5_frame_interpolation_rife.mp4"
TARGET_SEC="${TARGET_SEC:-10}"

if [[ ! -f "$SRC" ]]; then
  echo "Arquivo não encontrado: $SRC"
  exit 1
fi
if [[ ! -x "$RIFE" ]]; then
  echo "RIFE não instalado. Baixe em: https://github.com/nihui/rife-ncnn-vulkan/releases"
  exit 1
fi

DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$SRC")
NB=$(ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames,r_frame_rate -of csv=p=0 "$SRC" | head -1 | cut -d, -f1)
FPS=$(ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of csv=p=0 "$SRC")
TARGET_FRAMES=$(python3 -c "print(int(round($TARGET_SEC / $DUR * $NB)))")

echo "Origem: $SRC (${DUR}s) → alvo ${TARGET_SEC}s (${TARGET_FRAMES} frames @ ${FPS})"

rm -rf "$WORK"
mkdir -p "$WORK/input_frames" "$WORK/output_frames"

echo "[1/3] Extraindo frames..."
ffmpeg -y -hide_banner -loglevel error -i "$SRC" -an "$WORK/input_frames/frame_%06d.png"

echo "[2/3] RIFE v4.6 (${TARGET_FRAMES} frames)..."
"$RIFE" -i "$WORK/input_frames" -o "$WORK/output_frames" -n "$TARGET_FRAMES" \
  -m "$RIFE_DIR/rife-v4.6" -j 4:4:4

echo "[3/3] Encodando..."
ffmpeg -y -hide_banner -loglevel error -framerate "$FPS" -i "$WORK/output_frames/%08d.png" \
  -c:v libx264 -crf 20 -preset fast -pix_fmt yuv420p "$OUT"

D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT")
echo "Pronto: $OUT (${D}s)"
