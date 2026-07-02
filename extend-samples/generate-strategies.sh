#!/usr/bin/env bash
# Gera 3 versões estendidas (≥10s) a partir de um vídeo curto (~3s)
# Uso: ./generate-strategies.sh [caminho/origem.mp4]

set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="${1:-$ROOT/source.mp4}"
TARGET_SEC="${TARGET_SEC:-10}"

if [[ ! -f "$SRC" ]]; then
  echo "Arquivo não encontrado: $SRC"
  exit 1
fi

DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$SRC")
STRETCH=$(python3 -c "print($TARGET_SEC / $DUR)")       # ex.: 3.75 para 2.67s→10s
SLOW_DIVISOR=$(python3 -c "print($DUR / $TARGET_SEC)") # ex.: 0.267 (= 30% speed se origem=3s)

echo "Origem: $SRC (${DUR}s) → alvo ≥${TARGET_SEC}s"
echo "Stretch: ${STRETCH}x | Slow divisor (setpts=PTS/N): ${SLOW_DIVISOR}"

# 1) Frame interpolation (minterpolate + stretch temporal)
ffmpeg -y -hide_banner -loglevel error -i "$SRC" -an \
  -filter:v "minterpolate=fps=72:mi_mode=mci:mc_mode=obmc:me_mode=bidir,setpts=${STRETCH}*PTS" \
  -c:v libx264 -crf 20 -preset fast \
  "$ROOT/1_frame_interpolation.mp4"

# 2) Slow motion + interpolação (30% speed quando origem=3s → divisor 0.3)
ffmpeg -y -hide_banner -loglevel error -i "$SRC" -an \
  -filter:v "minterpolate=fps=60:mi_mode=mci:mc_mode=obmc:me_mode=bidir,setpts=PTS/${SLOW_DIVISOR}" \
  -c:v libx264 -crf 20 -preset fast \
  "$ROOT/2_slowmo_interpolation.mp4"

# 3) Loop inteligente: forward → reverse → forward → reverse
ffmpeg -y -hide_banner -loglevel error -i "$SRC" -an \
  -filter_complex "[0:v]split=4[v0][v1][v2][v3];[v1]reverse[r0];[v3]reverse[r1];[v0][r0][v2][r1]concat=n=4:v=1:a=0[outv]" \
  -map "[outv]" -c:v libx264 -crf 20 -preset fast \
  "$ROOT/3_smart_loop.mp4"

echo ""
echo "=== Resultado ==="
for f in 1_frame_interpolation.mp4 2_slowmo_interpolation.mp4 3_smart_loop.mp4; do
  d=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$ROOT/$f")
  echo "  $f: ${d}s"
done
