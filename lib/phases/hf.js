"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { config } = require("../config");
const { touch, setError } = require("../db");
const { log, logDebug, withRetry, formatBytes } = require("../utils");
const { forEachDbBatch, mapPool, partFilterClause } = require("../batch");
const { Status, HF_QUEUE, sqlIn } = require("../status");

const HF_COLUMNS = [
  "video",
  "caption",
  "aesthetic score",
  "motion score",
  "temporal consistency score",
  "camera motion",
  "frame",
  "fps",
  "seconds",
];

const HF_QUEUE_SQL = sqlIn(HF_QUEUE);

let parquetLookupCache = null;

function clearParquetLookupCache() {
  parquetLookupCache = null;
}

function applyHfMetadata(db, filename, meta) {
  if (!meta?.caption) {
    setError(db, filename, Status.HF_NOT_FOUND, "Sem match no Hugging Face");
    return "not_found";
  }

  touch(db, filename, {
    status: Status.HF_FOUND,
    caption: meta.caption,
    duration: Number(meta.seconds),
    aesthetic_score: Number(meta["aesthetic score"]),
    motion_score: Number(meta["motion score"]),
    temporal_consistency_score: Number(meta["temporal consistency score"]),
    camera_motion: meta["camera motion"],
    frame: Number(meta.frame),
    fps: Number(meta.fps),
    error: null,
  });
  return "found";
}

async function fetchParquetShardUrls() {
  const res = await fetch(config.hf.parquetListUrl);
  if (!res.ok) throw new Error(`HF parquet list HTTP ${res.status}`);
  return res.json();
}

async function downloadFile(url, dest) {
  if (fs.existsSync(dest)) return;
  logDebug(`Baixando ${path.basename(dest)}...`);
  const res = await withRetry(async () => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Download HTTP ${r.status}`);
    return r;
  }, `download ${path.basename(dest)}`);

  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.writeFile(dest, buf);
  logDebug(`Salvo ${path.basename(dest)} (${formatBytes(buf.length)})`);
}

async function ensureParquetCache() {
  const urls = await fetchParquetShardUrls();
  await fsp.mkdir(config.hf.cacheDir, { recursive: true });
  for (let i = 0; i < urls.length; i++) {
    await downloadFile(urls[i], path.join(config.hf.cacheDir, `${i}.parquet`));
  }
  return urls.length;
}

function getHfTargetList(db, args) {
  let query = `SELECT filename, local_path FROM videos WHERE status IN (${HF_QUEUE_SQL})`;
  query += partFilterClause(args);
  if (args.resume) query += ` AND caption IS NULL`;
  query += ` ORDER BY filename`;
  if (args.limit) query += ` LIMIT ${args.limit}`;
  return db.prepare(query).all();
}

async function localFileExists(localPath) {
  if (!localPath) return false;
  try {
    await fsp.access(localPath);
    return true;
  } catch {
    return false;
  }
}

function markMissingLocalFiles(db, rows) {
  let missing = 0;
  for (const row of rows) {
    if (!fs.existsSync(row.local_path)) {
      setError(db, row.filename, Status.MISSING_FILE, `Arquivo não encontrado: ${row.local_path}`);
      missing++;
    }
  }
  return missing;
}

async function buildParquetLookup(targetSet) {
  if (targetSet.size === 0) return new Map();

  const { asyncBufferFromFile, parquetReadObjects, parquetMetadataAsync } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");

  const index = new Map();
  const shardCount = await ensureParquetCache();
  const chunk = config.hf.parquetChunkSize;

  for (let i = 0; i < shardCount && targetSet.size > 0; i++) {
    const shardPath = path.join(config.hf.cacheDir, `${i}.parquet`);
    const file = await asyncBufferFromFile(shardPath);
    const meta = await parquetMetadataAsync(file);
    const totalRows = Number(meta.num_rows);

    logDebug(`HF índice: shard ${i + 1}/${shardCount} (${targetSet.size} pendentes)`);

    for (let start = 0; start < totalRows && targetSet.size > 0; start += chunk) {
      const end = Math.min(start + chunk, totalRows);
      const rows = await parquetReadObjects({
        file,
        compressors,
        columns: HF_COLUMNS,
        rowStart: start,
        rowEnd: end,
      });

      for (const row of rows) {
        const video = row.video;
        if (!targetSet.has(video)) continue;
        index.set(video, row);
        targetSet.delete(video);
      }
    }
  }

  logDebug(`HF índice pronto: ${index.size} matches`);
  return index;
}

async function getOrBuildParquetLookup(db, args) {
  if (parquetLookupCache) return parquetLookupCache;

  const pending = getHfTargetList(db, { ...args, limit: null });
  markMissingLocalFiles(db, pending.filter((r) => !fs.existsSync(r.local_path)));

  const filenames = pending.filter((r) => fs.existsSync(r.local_path)).map((r) => r.filename);
  if (filenames.length === 0) return new Map();

  logDebug(`HF: scan parquet para ${filenames.length} arquivos...`);
  parquetLookupCache = await buildParquetLookup(new Set(filenames));
  return parquetLookupCache;
}

async function cmdHfParquet(db, args) {
  await getOrBuildParquetLookup(db, args);
  const index = parquetLookupCache || new Map();

  const { batchNum, totals } = await forEachDbBatch(db, args, {
    baseQuery: `SELECT filename, local_path FROM videos WHERE status IN (${HF_QUEUE_SQL})`,
    resumeClause: ` AND caption IS NULL`,
    label: "HF (parquet)",
    initialTotals: { found: 0, notFound: 0, missing: 0 },
    async processBatch(rows, dbBatchNum) {
      let found = 0;
      let notFound = 0;
      let missing = 0;

      for (const row of rows) {
        if (!(await localFileExists(row.local_path))) {
          missing++;
          continue;
        }

        if (args.dryRun) {
          index.has(row.filename) ? found++ : notFound++;
          continue;
        }

        const meta = index.get(row.filename);
        if (meta) {
          applyHfMetadata(db, row.filename, meta) === "found" ? found++ : notFound++;
        } else {
          setError(db, row.filename, Status.HF_NOT_FOUND, "Sem match no parquet OpenVid-1M");
          notFound++;
        }
      }

      logDebug(`HF lote ${dbBatchNum}: ${found} ok, ${notFound} sem match, ${missing} sem arquivo`);
      return { found, notFound, missing };
    },
  });

  if (batchNum === 0) logDebug("Nenhum vídeo pending para cruzar com o parquet.");
  else logDebug(`HF: ${totals.found || 0} ok, ${totals.notFound || 0} sem match`);
}

async function fetchHfByFilename(filename) {
  const dataset = encodeURIComponent(config.hf.dataset);
  const query = encodeURIComponent(filename.replace(/\.mp4$/i, ""));
  const url = `${config.hf.searchUrl}?dataset=${dataset}&config=default&split=train&query=${query}`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`HF search HTTP ${res.status}`);
  const data = await res.json();
  const rows = data.rows || [];
  const exact = rows.find((r) => r.row?.video === filename);
  if (exact) return exact.row;
  const partial = rows.find((r) => r.row?.video?.includes(filename.replace(/\.mp4$/i, "")));
  return partial?.row || null;
}

async function cmdHfSearch(db, args) {
  await forEachDbBatch(db, args, {
    baseQuery: `SELECT filename FROM videos WHERE status IN (${HF_QUEUE_SQL})`,
    resumeClause: ` AND caption IS NULL`,
    label: "HF (search)",
    initialTotals: { found: 0, notFound: 0 },
    async processBatch(rows) {
      let found = 0;
      let notFound = 0;
      await mapPool(rows, config.concurrency.hf, async (row) => {
        if (args.dryRun) return;
        try {
          const meta = await withRetry(() => fetchHfByFilename(row.filename), `HF ${row.filename}`);
          applyHfMetadata(db, row.filename, meta) === "found" ? found++ : notFound++;
        } catch (err) {
          setError(db, row.filename, Status.ERROR, `HF: ${err.message}`);
        }
      });
      return { found, notFound };
    },
  });
}

async function cmdHf(db, args) {
  if (args.search) await cmdHfSearch(db, args);
  else await cmdHfParquet(db, args);
}

module.exports = { cmdHf, clearParquetLookupCache, ensureParquetCache };
