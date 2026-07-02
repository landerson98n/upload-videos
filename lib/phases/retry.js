"use strict";

const fsp = require("fs/promises");
const path = require("path");
const { config } = require("../config");
const { touch } = require("../db");
const { log } = require("../utils");
const { Status, RETRYABLE } = require("../status");
const { countByStatus } = require("../batch");

function resolveRetryStatuses(args) {
  if (args.statuses?.length) return args.statuses;
  return RETRYABLE;
}

function resolveStatusAfterRetry(row) {
  if (row.embedding_json && row.cloudfront_url) return Status.EMBEDDED;
  if (row.cloudfront_url && row.uuid) return Status.UPLOADED;
  if (row.caption) return Status.HF_FOUND;
  return Status.PENDING;
}

async function cmdRetry(db, args) {
  const statuses = resolveRetryStatuses(args);
  const invalid = statuses.filter((s) => !RETRYABLE.includes(s) && s !== Status.AUDIO_ONLY);
  if (invalid.length) {
    throw new Error(`Status inválidos para retry: ${invalid.join(", ")}`);
  }

  const placeholders = statuses.map(() => "?").join(", ");
  let query = `SELECT * FROM videos WHERE status IN (${placeholders})`;
  const params = [...statuses];

  if (args.limit) {
    query += ` LIMIT ?`;
    params.push(args.limit);
  }

  const rows = db.prepare(query).all(...params);
  if (rows.length === 0) {
    log("Retry: nenhum registro encontrado");
    return { reset: 0 };
  }

  let reset = 0;
  let skipped = 0;
  const toReset = [];

  for (const row of rows) {
    if (row.status === Status.MISSING_FILE) {
      try {
        await fsp.access(row.local_path);
      } catch {
        skipped++;
        continue;
      }
    }
    toReset.push(row);
  }

  const tx = db.transaction(() => {
    for (const row of toReset) {
      const nextStatus = resolveStatusAfterRetry(row);
      touch(db, row.filename, { status: nextStatus, error: null });
      reset++;
    }
  });
  tx();

  log(`Retry: ${reset} registros reenfileirados (${skipped} missing_file ainda ausentes)`);
  for (const s of statuses) {
    const remaining = countByStatus(db, s);
    if (remaining) log(`  ${s}: ${remaining} restantes`);
  }

  return { reset, skipped };
}

async function cmdConvert(args) {
  const { convertPartDir } = require("../convert");
  const { formatGb } = require("../utils");
  const { getVideoDirs } = require("../config");

  let dirs = getVideoDirs(args);
  if (args.part != null) {
    dirs = [config.openvid.partDir(args.part)];
  }

  let totalConverted = 0;
  let totalBytes = 0;

  for (const dir of dirs) {
    try {
      await fsp.access(dir);
    } catch {
      continue;
    }
    log(`Convertendo em ${path.basename(dir)}…`);
    const result = await convertPartDir(dir);
    totalConverted += result.converted;
    totalBytes += result.bytes;
    log(
      `  ${path.basename(dir)}: ${result.converted} convertidos, ${result.skipped} ok, ${result.failed} erros, ${result.audioOnly} audio-only`
    );
  }

  log(`Conversão total: ${totalConverted} arquivos (${formatGb(totalBytes)})`);
}

module.exports = { cmdRetry, cmdConvert, resolveStatusAfterRetry };
