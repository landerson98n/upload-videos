"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { run, ffprobeValue, probeStreams } = require("./ffmpeg");
const { config } = require("./config");
const { log, logDebug } = require("./utils");
const { collectMediaFiles } = require("./media-files");

function isMp4aFile(filePath) {
  return /\.mp4a$/i.test(filePath);
}

async function classifyMedia(filePath) {
  if (isMp4aFile(filePath)) {
    return { kind: "needs_convert", reason: "extensão .mp4a" };
  }

  try {
    const { video, audio } = await probeStreams(filePath);
    if (!video && audio) {
      return { kind: "audio_only", reason: "somente áudio" };
    }
    if (!video) {
      return { kind: "needs_convert", reason: "sem stream de vídeo" };
    }
    const vCodec = (video.codec_name || "").toLowerCase();
    if (vCodec === "mp4a" || vCodec === "aac") {
      return { kind: "needs_convert", reason: `codec de vídeo inválido: ${vCodec}` };
    }
    if (audio && (audio.codec_name || "").toLowerCase() === "unknown") {
      return { kind: "needs_convert", reason: "codec de áudio desconhecido" };
    }
    return { kind: "ok", reason: null };
  } catch (err) {
    return { kind: "needs_convert", reason: `ffprobe falhou: ${err.message}` };
  }
}

async function needsConversion(filePath) {
  const c = await classifyMedia(filePath);
  return { needed: c.kind === "needs_convert", reason: c.reason, audioOnly: c.kind === "audio_only" };
}

function outputPathFor(inputPath) {
  if (isMp4aFile(inputPath)) {
    return inputPath.replace(/\.mp4a$/i, ".mp4");
  }
  const dir = path.dirname(inputPath);
  const base = path.basename(inputPath, path.extname(inputPath));
  return path.join(dir, `${base}_converted.mp4`);
}

async function convertToMp4(inputPath, outputPath) {
  await fsp.mkdir(path.dirname(outputPath), { recursive: true });

  const { video, audio } = await probeStreams(inputPath).catch(() => ({
    video: null,
    audio: null,
  }));

  if (!video && audio) {
    await run(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        outputPath,
      ],
      { quiet: true }
    );
    return outputPath;
  }

  try {
    await run(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        outputPath,
      ],
      { quiet: true }
    );
    const afterCopy = await needsConversion(outputPath);
    if (!afterCopy.needed) return outputPath;
    await fsp.unlink(outputPath).catch(() => {});
  } catch {
    await fsp.unlink(outputPath).catch(() => {});
  }

  await run(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    { quiet: true }
  );

  const vCodec = await ffprobeValue(outputPath, [
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=codec_name",
  ]);

  if (!vCodec || vCodec === "aac" || vCodec === "mp4a") {
    if (!video && audio) return outputPath;
    throw new Error(`Conversão produziu codec inválido: ${vCodec}`);
  }

  return outputPath;
}

async function finalizeConversion(inputPath, outPath) {
  if (inputPath === outPath) return outPath;

  if (isMp4aFile(inputPath)) {
    await fsp.unlink(inputPath).catch(() => {});
    return outPath;
  }

  await fsp.unlink(inputPath).catch(() => {});
  await fsp.rename(outPath, inputPath);
  return inputPath;
}

async function convertPartDir(partDir, options = {}) {
  const { onProgress, concurrency = config.concurrency.convert } = options;
  if (!fs.existsSync(partDir)) {
    return { converted: 0, skipped: 0, failed: 0, audioOnly: 0, bytes: 0, total: 0 };
  }

  const candidates = await collectMediaFiles(partDir, {
    extensions: [".mp4", ".mp4a", ".MP4A"],
  });

  let converted = 0;
  let skipped = 0;
  let failed = 0;
  let audioOnly = 0;
  let bytes = 0;
  let index = 0;

  async function worker() {
    while (index < candidates.length) {
      const i = index++;
      const { filename, localPath: inputPath, relativePath } = candidates[i];

      try {
        const stat = await fsp.stat(inputPath);
        if (stat.size === 0) continue;

        const check = await classifyMedia(inputPath);
        if (check.kind === "audio_only") {
          audioOnly++;
          continue;
        }
        if (check.kind === "ok") {
          skipped++;
          continue;
        }

        const outPath = outputPathFor(inputPath);
        if (fs.existsSync(outPath)) {
          const outStat = await fsp.stat(outPath);
          if (outStat.size > 0) {
            const stillBad = await needsConversion(inputPath);
            if (!stillBad.needed) {
              skipped++;
              continue;
            }
            await finalizeConversion(inputPath, outPath);
            converted++;
            const finalPath = isMp4aFile(inputPath) ? outPath : inputPath;
            bytes += (await fsp.stat(finalPath)).size;
            continue;
          }
        }

        logDebug(`Convertendo ${relativePath} → ${path.basename(outPath)} (${check.reason})`);
        await convertToMp4(inputPath, outPath);

        const finalPath = await finalizeConversion(inputPath, outPath);
        bytes += (await fsp.stat(finalPath)).size;
        converted++;

        if (onProgress) onProgress({ converted, skipped, failed, audioOnly, total: candidates.length });
      } catch (err) {
        failed++;
        log(`Erro ao converter ${relativePath}: ${err.message}`);
      }
    }
  }

  const workers = Math.min(concurrency, candidates.length || 1);
  await Promise.all(Array.from({ length: workers }, worker));

  return { converted, skipped, failed, audioOnly, bytes, total: candidates.length };
}

async function ensureMp4ForUpload(localPath, filename, options = {}) {
  if (!config.ingest.convertMp4a) {
    return { uploadPath: localPath, converted: false };
  }

  const check = await classifyMedia(localPath);
  if (check.kind === "audio_only") {
    throw new Error(`Arquivo audio-only não suportado para upload: ${filename}`);
  }
  if (check.kind === "ok") {
    return { uploadPath: localPath, converted: false };
  }

  const logFn = options.log || log;
  await fsp.mkdir(config.ingest.convertCacheDir, { recursive: true });

  const safe = filename.replace(/[^\w.-]+/g, "_");
  const cachePath = path.join(config.ingest.convertCacheDir, `${safe}.mp4`);

  if (fs.existsSync(cachePath)) {
    const cached = await classifyMedia(cachePath);
    if (cached.kind === "ok") {
      logFn(`Cache conversão reutilizado: ${filename}`);
      return { uploadPath: cachePath, converted: true };
    }
    await fsp.unlink(cachePath).catch(() => {});
  }

  logFn(`Convertendo mp4a→mp4 antes do upload: ${filename} (${check.reason})`);
  await convertToMp4(localPath, cachePath);
  return { uploadPath: cachePath, converted: true };
}

module.exports = {
  isMp4aFile,
  classifyMedia,
  needsConversion,
  convertToMp4,
  convertPartDir,
  outputPathFor,
  finalizeConversion,
  ensureMp4ForUpload,
};
