"use strict";

const { config } = require("./config");
const { logDebug, sleep } = require("./utils");
const { PIPELINE_ACTIVE, sqlIn } = require("./status");

const ALLOWED_ORDER = new Set(["filename", "updated_at", "file_size"]);

function partSourceDir(partNum) {
  return config.openvid.partDirName(partNum);
}

function partFilterClause(args, column = "source_dir") {
  if (args.part == null) return "";
  const dir = partSourceDir(args.part).replace(/'/g, "''");
  return ` AND ${column} = '${dir}'`;
}

function countInPipelineForPart(db, partNum) {
  const dir = partSourceDir(partNum).replace(/'/g, "''");
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM videos WHERE source_dir = '${dir}' AND status IN (${sqlIn(PIPELINE_ACTIVE)})`
    )
    .get().c;
}

async function mapPool(items, concurrency, worker) {
  const results = [];
  let index = 0;

  async function runner() {
    while (index < items.length) {
      const i = index++;
      results[i] = await worker(items[i], i);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length || 1) }, runner));
  return results;
}

function resolveBatchSize(args) {
  const size = args.batchSize || config.batch.size;
  if (!Number.isFinite(size) || size < 1) {
    throw new Error(`PIPELINE_BATCH_SIZE inválido: ${size}`);
  }
  return size;
}

function countInPipeline(db) {
  return db
    .prepare(`SELECT COUNT(*) AS c FROM videos WHERE status IN (${sqlIn(PIPELINE_ACTIVE)})`)
    .get().c;
}

async function forEachDbBatch(db, args, options) {
  const { baseQuery, resumeClause = "", orderBy = "filename", label, processBatch } = options;

  if (!ALLOWED_ORDER.has(orderBy)) {
    throw new Error(`orderBy inválido: ${orderBy}`);
  }

  const batchSize = resolveBatchSize(args);
  let batchNum = 0;
  let totalProcessed = 0;
  const maxTotal = args.limit ?? Infinity;
  const totals = { ...(options.initialTotals || {}) };

  while (totalProcessed < maxTotal) {
    const limit = Math.min(batchSize, maxTotal - totalProcessed);
    let query = baseQuery + partFilterClause(args);
    if (args.resume && resumeClause) query += resumeClause;
    query += ` ORDER BY ${orderBy} LIMIT ${limit}`;

    const rows = db.prepare(query).all();
    if (rows.length === 0) break;

    batchNum++;
    logDebug(`${label} lote ${batchNum}: ${rows.length} vídeos`);
    const stats = await processBatch(rows, batchNum, totals);
    if (stats) {
      for (const [key, value] of Object.entries(stats)) {
        totals[key] = (totals[key] || 0) + value;
      }
    }
    totalProcessed += rows.length;
    logDebug(`${label} lote ${batchNum} concluído (${totalProcessed} processados)`);

    if (config.batch.delayMs > 0 && rows.length === limit && totalProcessed < maxTotal) {
      logDebug(`Pausa entre lotes (${label}): ${config.batch.delayMs}ms`);
      await sleep(config.batch.delayMs);
    }
  }

  return { batchNum, totalProcessed, totals };
}

function countByStatus(db, status) {
  return db.prepare("SELECT COUNT(*) AS c FROM videos WHERE status = ?").get(status).c;
}

module.exports = {
  mapPool,
  resolveBatchSize,
  countInPipeline,
  countInPipelineForPart,
  partFilterClause,
  partSourceDir,
  forEachDbBatch,
  countByStatus,
};
