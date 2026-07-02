"use strict";

const { config } = require("../config");
const { touch, setError } = require("../db");
const { log, logDebug, formatGb, sleep } = require("../utils");
const { forEachDbBatch } = require("../batch");
const { getPipelineStats } = require("../stats");
const { getPgPool } = require("../pg-pool");
const { Status } = require("../status");
const { insertRowsSafely, embeddingToPgVector } = require("../pg-insert");

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function cmdInsert(db, args) {
  const pool = getPgPool(config);
  const insertCfg = config.pg.insert;
  const pgRetryOptions = { maxAttempts: insertCfg.maxRetries };

  const { batchNum, totalProcessed, totals } = await forEachDbBatch(db, args, {
    baseQuery: `
      SELECT filename, uuid, caption, cloudfront_url, duration, embedding_json, file_size
      FROM videos
      WHERE status = '${Status.EMBEDDED}' AND embedding_json IS NOT NULL AND cloudfront_url IS NOT NULL
    `,
    resumeClause: "",
    label: "Insert PG",
    initialTotals: { ok: 0, fail: 0, bytes: 0 },
    async processBatch(rows, dbBatchNum) {
      let ok = 0;
      let fail = 0;
      let bytes = 0;

      if (args.dryRun) {
        return { ok: rows.length, fail: 0, bytes: 0 };
      }

      const subBatches = chunkArray(rows, insertCfg.subBatchSize);

      for (let i = 0; i < subBatches.length; i++) {
        const subBatch = subBatches[i];
        const client = await pool.connect();

        try {
          await client.query(`SET statement_timeout = ${config.pg.statementTimeoutMs}`);

          const { inserted, invalid } = await insertRowsSafely(
            client,
            subBatch,
            config,
            pgRetryOptions
          );

          for (const item of inserted) {
            touch(db, item.filename, { status: Status.DONE, error: null });
            ok++;
            bytes += item.fileBytes;
          }

          for (const { row, err } of invalid) {
            setError(db, row.filename, Status.ERROR, `PG: ${err.message}`);
            fail++;
          }
        } finally {
          client.release();
        }

        if (insertCfg.delayMs > 0) {
          await sleep(insertCfg.delayMs);
        }

        if (insertCfg.batchDelayMs > 0 && i < subBatches.length - 1) {
          await sleep(insertCfg.batchDelayMs);
        }
      }

      const stats = getPipelineStats(db);
      logDebug(
        `Insert lote ${dbBatchNum}: +${ok} | Total PG: ${stats.inPg} (${stats.inPgGb})`
      );
      return { ok, fail, bytes };
    },
  });

  if (batchNum === 0) logDebug("Insert: nenhum registro pendente");
  else logDebug(`Insert PG: +${totals.ok} vídeos (${formatGb(totals.bytes || 0)})`);

  return { batchNum, totalProcessed, totals };
}

module.exports = { cmdInsert, embeddingToPgVector };
