"use strict";

const fsp = require("fs/promises");
const path = require("path");
const { run, probeDuration, probeFrameInfo } = require("./lib/ffmpeg");
const { ensureMp4ForUpload } = require("./lib/convert");

function resolveExtendConfig(root, env = process.env) {
  const rifeDir = path.resolve(
    root,
    env.RIFE_DIR || "./extend-samples/tools/rife-ncnn-vulkan-20221029-macos"
  );
  const modelName = env.RIFE_MODEL || "rife-v4";
  const frameFormat = (env.RIFE_FRAME_FORMAT || "jpg").toLowerCase();
  const method = (env.EXTEND_METHOD || "ffmpeg").toLowerCase();
  const enabled =
    env.EXTEND_ENABLED != null
      ? env.EXTEND_ENABLED !== "false"
      : env.RIFE_ENABLED !== "false";

  return {
    method,
    enabled,
    rifeDir,
    rifeBin: path.join(rifeDir, "rife-ncnn-vulkan"),
    modelName,
    modelPath: path.join(rifeDir, modelName),
    cacheDir: path.resolve(
      root,
      env.EXTEND_CACHE_DIR || env.RIFE_CACHE_DIR || "./.extend_cache"
    ),
    jobs: env.RIFE_JOBS || "6:6:6",
    frameFormat,
    framePattern: `%08d.${frameFormat}`,
    frameQuality: Number(env.RIFE_FRAME_QUALITY || 3),
    interpolateFps: Number(env.EXTEND_INTERPOLATE_FPS || 72),
    encodePreset: env.EXTEND_ENCODE_PRESET || env.RIFE_ENCODE_PRESET || "fast",
    encodeCrf: Number(env.EXTEND_ENCODE_CRF || env.RIFE_ENCODE_CRF || 20),
    minDurationSec: Number(
      env.EXTEND_MIN_DURATION_SEC || env.RIFE_MIN_DURATION_SEC || 10
    ),
    targetDurationSec: Number(
      env.EXTEND_TARGET_DURATION_SEC || env.RIFE_TARGET_DURATION_SEC || 10
    ),
    concurrency: Number(env.EXTEND_CONCURRENCY || env.RIFE_CONCURRENCY || 1),
  };
}

/** @deprecated use resolveExtendConfig */
const resolveRifePaths = resolveExtendConfig;

function buildCachePath(cacheDir, filename, targetSec, method = "ffmpeg") {
  const safe = filename.replace(/[^\w.-]+/g, "_");
  const tag = method === "rife" ? "rife" : "extended";
  return path.join(cacheDir, `${safe}_${tag}_${targetSec}s.mp4`);
}

async function extendVideoWithFfmpeg(inputPath, outputPath, options = {}) {
  const {
    targetDurationSec = 10,
    interpolateFps = 72,
    encodePreset = "fast",
    encodeCrf = 20,
    log = () => {},
  } = options;

  const duration = await probeDuration(inputPath);
  if (duration >= targetDurationSec) {
    return { extended: false, duration, outputPath: inputPath };
  }

  const stretch = targetDurationSec / duration;
  const filter = `minterpolate=fps=${interpolateFps}:mi_mode=mci:mc_mode=obmc:me_mode=bidir,setpts=${stretch}*PTS`;

  log(
    `ffmpeg ${path.basename(inputPath)}: ${duration.toFixed(2)}s → ${targetDurationSec}s (stretch ${stretch.toFixed(2)}x)`
  );

  await run(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-an",
      "-filter:v",
      filter,
      "-c:v",
      "libx264",
      "-crf",
      String(encodeCrf),
      "-preset",
      encodePreset,
      "-pix_fmt",
      "yuv420p",
      outputPath,
    ],
    { quiet: true }
  );

  const extendedDuration = await probeDuration(outputPath);
  return { extended: true, duration: extendedDuration, outputPath };
}

async function extendVideoWithRife(inputPath, outputPath, options = {}) {
  const {
    targetDurationSec = 10,
    rifeBin,
    modelPath,
    jobs = "6:6:6",
    frameFormat = "jpg",
    framePattern = "%08d.jpg",
    frameQuality = 3,
    encodePreset = "ultrafast",
    encodeCrf = 22,
    log = () => {},
  } = options;

  try {
    await fsp.access(rifeBin);
  } catch {
    throw new Error(`RIFE não encontrado: ${rifeBin}`);
  }

  const duration = await probeDuration(inputPath);
  if (duration >= targetDurationSec) {
    return { extended: false, duration, outputPath: inputPath };
  }

  const { nb, fps } = await probeFrameInfo(inputPath);
  const targetFrames = Math.round((targetDurationSec / duration) * nb);
  const workDir = `${outputPath}.work`;

  await fsp.rm(workDir, { recursive: true, force: true });
  const inputFrames = path.join(workDir, "input_frames");
  const outputFrames = path.join(workDir, "output_frames");
  await fsp.mkdir(inputFrames, { recursive: true });
  await fsp.mkdir(outputFrames, { recursive: true });

  log(
    `RIFE ${path.basename(inputPath)}: ${duration.toFixed(2)}s → ${targetDurationSec}s (${nb}→${targetFrames} frames)`
  );

  const inputPattern = path.join(inputFrames, `frame_%06d.${frameFormat}`);
  const extractArgs = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    inputPath,
    "-an",
  ];
  if (frameFormat === "jpg" || frameFormat === "jpeg") {
    extractArgs.push("-q:v", String(frameQuality));
  }
  extractArgs.push(inputPattern);

  await run("ffmpeg", extractArgs, { quiet: true });

  await run(
    rifeBin,
    [
      "-i",
      inputFrames,
      "-o",
      outputFrames,
      "-n",
      String(targetFrames),
      "-m",
      modelPath,
      "-j",
      jobs,
      "-f",
      framePattern,
    ],
    { quiet: true }
  );

  await run(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-framerate",
      fps,
      "-i",
      path.join(outputFrames, framePattern),
      "-c:v",
      "libx264",
      "-crf",
      String(encodeCrf),
      "-preset",
      encodePreset,
      "-pix_fmt",
      "yuv420p",
      outputPath,
    ],
    { quiet: true }
  );

  await fsp.rm(workDir, { recursive: true, force: true });

  const extendedDuration = await probeDuration(outputPath);
  return { extended: true, duration: extendedDuration, outputPath };
}

async function findCachedExtend(cacheDir, filename, targetSec) {
  const candidates = [
    buildCachePath(cacheDir, filename, targetSec, "ffmpeg"),
    buildCachePath(cacheDir, filename, targetSec, "rife"),
  ];
  for (const cachePath of candidates) {
    try {
      await fsp.access(cachePath);
      const cachedDuration = await probeDuration(cachePath);
      if (cachedDuration >= targetSec - 0.5) {
        return { cachePath, cachedDuration };
      }
      await fsp.rm(cachePath, { force: true });
    } catch {
      /* tenta próximo */
    }
  }
  return null;
}

async function prepareVideoForUpload(localPath, filename, options = {}) {
  const cfg = resolveExtendConfig(
    options.root || path.dirname(require.main?.filename || "."),
    options.env
  );
  const log = options.log || (() => {});

  let workingPath = localPath;
  if (options.ensureMp4 !== false) {
    const ensured = await ensureMp4ForUpload(localPath, filename, { log });
    workingPath = ensured.uploadPath;
  }

  const actualDuration = await probeDuration(workingPath);
  if (!cfg.enabled || actualDuration >= cfg.minDurationSec) {
    return { uploadPath: workingPath, duration: actualDuration, extended: false };
  }

  await fsp.mkdir(cfg.cacheDir, { recursive: true });
  const cachePath = buildCachePath(
    cfg.cacheDir,
    filename,
    cfg.targetDurationSec,
    cfg.method
  );

  const cached = await findCachedExtend(cfg.cacheDir, filename, cfg.targetDurationSec);
  if (cached) {
    log(`Cache estendido reutilizado: ${filename} (${cached.cachedDuration.toFixed(2)}s)`);
    return {
      uploadPath: cached.cachePath,
      duration: cached.cachedDuration,
      extended: true,
    };
  }

  const extendOptions = {
    targetDurationSec: cfg.targetDurationSec,
    interpolateFps: cfg.interpolateFps,
    encodePreset: cfg.encodePreset,
    encodeCrf: cfg.encodeCrf,
    log,
  };

  const result =
    cfg.method === "rife"
      ? await extendVideoWithRife(workingPath, cachePath, {
          ...extendOptions,
          rifeBin: cfg.rifeBin,
          modelPath: cfg.modelPath,
          jobs: cfg.jobs,
          frameFormat: cfg.frameFormat,
          framePattern: cfg.framePattern,
          frameQuality: cfg.frameQuality,
        })
      : await extendVideoWithFfmpeg(workingPath, cachePath, extendOptions);

  return {
    uploadPath: result.outputPath,
    duration: result.duration,
    extended: result.extended,
  };
}

class Semaphore {
  constructor(max) {
    this.max = max;
    this.current = 0;
    this.queue = [];
  }

  async acquire() {
    if (this.current < this.max) {
      this.current++;
      return;
    }
    await new Promise((resolve) => this.queue.push(resolve));
    this.current++;
  }

  release() {
    this.current--;
    const next = this.queue.shift();
    if (next) next();
  }
}

function createRifeSemaphore(env = process.env) {
  const cfg = resolveExtendConfig(process.cwd(), env);
  return new Semaphore(Math.max(1, cfg.concurrency));
}

module.exports = {
  resolveExtendConfig,
  resolveRifePaths,
  probeDuration,
  extendVideoWithFfmpeg,
  extendVideoWithRife,
  prepareVideoForUpload,
  createRifeSemaphore,
};
