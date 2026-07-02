"use strict";

const fs = require("fs");
const path = require("path");
const { commandExists } = require("./utils");

const ROOT = path.resolve(__dirname, "..");

function getVideosDirs(dataDir, env = process.env) {
  if (env.VIDEOS_DIRS) {
    return env.VIDEOS_DIRS.split(",")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => path.resolve(ROOT, d));
  }
  if (env.VIDEOS_DIR) {
    return [path.resolve(ROOT, env.VIDEOS_DIR)];
  }

  const searchRoots = [ROOT, dataDir];
  const dirs = new Set();

  for (const base of searchRoots) {
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      if (!name.startsWith("OpenVid_part")) continue;
      const full = path.join(base, name);
      if (fs.statSync(full).isDirectory()) dirs.add(full);
    }
  }

  return [...dirs].sort();
}

function resolvePgSsl(databaseUrl, rejectUnauthorized, caPath) {
  if (!databaseUrl) return false;

  const usesSsl = /supabase\.co|amazonaws\.com|neon\.tech|sslmode=require|ssl=true/i.test(
    databaseUrl
  );

  if (caPath && fs.existsSync(caPath)) {
    return {
      rejectUnauthorized: true,
      ca: fs.readFileSync(caPath, "utf8"),
    };
  }

  if (usesSsl) {
    return { rejectUnauthorized: rejectUnauthorized };
  }

  return rejectUnauthorized ? { rejectUnauthorized: true } : false;
}

function buildConfig(env = process.env) {
  const dataDir = path.resolve(ROOT, env.DATA_DIR || "./data");
  const zipsDir = path.resolve(ROOT, env.ZIPS_DIR || path.join(dataDir, "zips"));
  const partStart = Number(env.OPENVID_PART_START ?? 0);
  const partEnd = Number(env.OPENVID_PART_END ?? 128);
  const hfDataset = env.HF_DATASET || "nkp37/OpenVid-1M";
  // Supabase/poolers: false por padrão. Use PG_SSL_REJECT_UNAUTHORIZED=true só com CA própria.
  const pgRejectUnauthorized = env.PG_SSL_REJECT_UNAUTHORIZED === "true";
  const pgCaPath = env.PG_SSL_CA_PATH ? path.resolve(ROOT, env.PG_SSL_CA_PATH) : null;

  return {
    root: ROOT,
    dataDir,
    zipsDir,
    openvid: {
      partStart,
      partEnd,
      baseUrl: `https://huggingface.co/datasets/${hfDataset}/resolve/main`,
      zipName: (n) => `OpenVid_part${n}.zip`,
      partDirName: (n) => `OpenVid_part${n}`,
      zipUrl: (n) =>
        `https://huggingface.co/datasets/${hfDataset}/resolve/main/OpenVid_part${n}.zip`,
      partDir: (n) => path.join(dataDir, `OpenVid_part${n}`),
      zipPath: (n) => path.join(zipsDir, `OpenVid_part${n}.zip`),
    },
    get videosDirs() {
      return getVideosDirs(dataDir, env);
    },
    aws: {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      region: env.AWS_REGION || "us-east-2",
      bucket: env.S3_BUCKET || "zenpost-videos",
      prefix: (env.S3_PREFIX || "base_videos/").replace(/\/?$/, "/"),
    },
    cloudfrontBase: (env.CLOUDFRONT_BASE_URL || "").replace(/\/$/, ""),
    databaseUrl: env.DATABASE_URL,
    pg: {
      ssl: resolvePgSsl(env.DATABASE_URL, pgRejectUnauthorized, pgCaPath),
      poolMax: Number(env.PG_POOL_MAX || 2),
      connectionTimeoutMs: Number(env.PG_CONNECTION_TIMEOUT_MS || 10_000),
      idleTimeoutMs: Number(env.PG_IDLE_TIMEOUT_MS || 30_000),
      statementTimeoutMs: Number(env.PG_STATEMENT_TIMEOUT_MS || 30_000),
      applicationName: env.PG_APPLICATION_NAME || "upload_video_pipeline",
      insert: {
        delayMs: Number(env.PG_INSERT_DELAY_MS || 100),
        batchDelayMs: Number(env.PG_INSERT_BATCH_DELAY_MS || 500),
        subBatchSize: Number(env.PG_INSERT_SUB_BATCH_SIZE || 10),
        maxRetries: Number(env.PG_INSERT_MAX_RETRIES || 2),
        embeddingDim: Number(env.PG_EMBEDDING_DIM || 1536),
        captionMaxLen: Number(env.PG_CAPTION_MAX_LEN || 4000),
      },
    },
    openai: {
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small",
      url: "https://api.openai.com/v1/embeddings",
      batchSize: Number(env.OPENAI_BATCH_SIZE || 50),
      batchDelayMs: Number(env.OPENAI_BATCH_DELAY_MS || 300),
    },
    hf: {
      dataset: hfDataset,
      cacheDir: path.resolve(ROOT, env.HF_CACHE_DIR || "./hf_cache"),
      parquetListUrl: `https://huggingface.co/api/datasets/${hfDataset}/parquet/default/train`,
      searchUrl: "https://datasets-server.huggingface.co/search",
      parquetChunkSize: Number(env.HF_PARQUET_CHUNK_SIZE || 10000),
    },
    concurrency: {
      hf: Number(env.HF_CONCURRENCY || 8),
      upload: Number(env.UPLOAD_CONCURRENCY || 3),
      openai: Number(env.OPENAI_CONCURRENCY || 5),
      convert: Number(env.CONVERT_CONCURRENCY || 2),
    },
    ingest: {
      deleteZipAfterExtract: env.DELETE_ZIP_AFTER_EXTRACT !== "false",
      deletePartDirAfterPipeline: env.DELETE_PART_DIR_AFTER_PIPELINE !== "false",
      useWget: env.USE_WGET !== "false",
      convertMp4a: env.CONVERT_MP4A !== "false",
      convertCacheDir: path.resolve(ROOT, env.CONVERT_CACHE_DIR || "./.convert_cache"),
    },
    batch: {
      size: Number(env.PIPELINE_BATCH_SIZE || 100),
      delayMs: Number(env.PIPELINE_BATCH_DELAY_MS || 0),
    },
    rife: null,
  };
}

const config = buildConfig();

function getVideoDirs(args = null) {
  if (args?.dir) {
    return args.dir
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => (path.isAbsolute(d) ? d : path.resolve(ROOT, d)));
  }
  return config.videosDirs;
}

function validateConfig(command) {
  const pipelineCommands = ["upload", "run", "local", "server", "retry"];
  const needsAws = pipelineCommands.includes(command);
  const needsOpenai = ["embed", "run", "local", "server", "retry"].includes(command);
  const needsPg = ["insert", "run", "local", "server", "retry"].includes(command);
  const needsTools = [
    "ingest",
    "download",
    "extract",
    "convert",
    "upload",
    "run",
    "local",
    "server",
    "retry",
  ].includes(command);

  if (needsAws && (!config.aws.accessKeyId || !config.aws.secretAccessKey)) {
    throw new Error("AWS_ACCESS_KEY_ID e AWS_SECRET_ACCESS_KEY são obrigatórios");
  }
  if (needsOpenai && !config.openai.apiKey) {
    throw new Error("OPENAI_API_KEY é obrigatório");
  }
  if (needsPg && !config.databaseUrl) {
    throw new Error("DATABASE_URL é obrigatório");
  }
  if (pipelineCommands.includes(command) && !config.cloudfrontBase) {
    throw new Error("CLOUDFRONT_BASE_URL é obrigatório");
  }

  return { needsTools };
}

async function assertTools(options = {}) {
  const { needsFfmpeg = true, needsWget = false, needsUnzip = false } = options;
  const missing = [];

  if (needsFfmpeg) {
    if (!(await commandExists("ffmpeg"))) missing.push("ffmpeg");
    if (!(await commandExists("ffprobe"))) missing.push("ffprobe");
  }
  if (needsWget && !(await commandExists("wget"))) {
    missing.push("wget (ou defina USE_WGET=false)");
  }
  if (needsUnzip && !(await commandExists("unzip")) && !(await commandExists("7z"))) {
    missing.push("unzip ou 7z");
  }

  if (missing.length) {
    throw new Error(`Ferramentas ausentes: ${missing.join(", ")}`);
  }
}

/** @deprecated use config.videosDirs getter */
function refreshVideosDirs() {
  /* no-op: videosDirs é calculado dinamicamente */
}

module.exports = {
  config,
  buildConfig,
  getVideosDirs,
  getVideoDirs,
  validateConfig,
  assertTools,
  refreshVideosDirs,
  ROOT,
};
