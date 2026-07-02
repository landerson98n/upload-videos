# Comparação de estratégias para estender vídeos curtos (≥10s)

## Origem

| Arquivo | Duração | Resolução |
|---|---|---|
| `source.mp4` | ~2,67s | 512×512 H.264 |

> Vídeo real do pipeline (`pexels_landscape_landscape_6590288_002.mp4`).  
> Para um clipe de **3,0s exatos**, a estratégia 2 usaria `setpts=PTS/0.3` (30% velocidade → 10s).

## Saídas geradas (ffmpeg)

| # | Arquivo | Estratégia | Duração | Filtros principais |
|---|---|---|---|---|
| 1 | `1_frame_interpolation.mp4` | Interpolação (rápida) | ~10,3s | `minterpolate` obmc + `setpts=3.75*PTS` + crf 20 fast |
| 4 | `4_frame_interpolation_hq.mp4` | **Interpolação HQ máxima** | ~10,3s | `aobmc` + `vsbmc=1` + **fps 200** + crf 17 slow film |
| 2 | `2_slowmo_interpolation.mp4` | Slow motion + interpolação | ~10,4s | `minterpolate` + `setpts=PTS/0.25` |
| 3 | `3_smart_loop.mp4` | Loop fwd/rev ×2 | ~10,7s | `reverse` + `concat` (4 segmentos) |

### HQ máxima (`4_frame_interpolation_hq.mp4`)

```bash
ffmpeg -y -i source.mp4 -an \
  -filter:v "minterpolate=fps=200:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,setpts=4*PTS" \
  -c:v libx264 -crf 17 -preset slow -tune film -profile:v high -pix_fmt yuv420p \
  4_frame_interpolation_hq.mp4
```

~16s de processamento por clipe (512×512). ~2× o tamanho do arquivo vs versão rápida.

## Regenerar

```bash
chmod +x generate-strategies.sh
./generate-strategies.sh source.mp4
```

Com outro vídeo:

```bash
./generate-strategies.sh /caminho/para/video_3s.mp4
```

## O que observar na avaliação

1. **Interpolação** — movimento mais suave, mas pode borrar ou “derreter” em cenas rápidas.
2. **Slow mo + interpolação** — similar à #1, sensação de câmera lenta; melhor que só `setpts` sem `minterpolate`.
3. **Loop inteligente** — mais rápido de gerar; pode ter “seam” visível no ponto forward↔reverse; ideal para paisagem/loop natural.

## Limitações (ffmpeg vs RIFE/Topaz)

O `minterpolate` do ffmpeg é **motion interpolation básica**, não RIFE/FILM/Topaz.  
Para produção em massa, teste qual estratégia passa no QA visual antes de integrar ao pipeline.
