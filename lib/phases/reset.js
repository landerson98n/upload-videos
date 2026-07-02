"use strict";

const fsp = require("fs/promises");
const fs = require("fs");
const path = require("path");
const { config } = require("../config");
const { log } = require("../utils");
const { getPgPool } = require("../pg-pool");

async function resetPostgres() {
  const pool = getPgPool(config);
  const client = await pool.connect();
  try {
    await client.query("DELETE FROM public.videos");
    log("PostgreSQL: tabela public.videos limpa");
  } finally {
    client.release();
  }
}

async function cleanDataFiles(fromPart) {
  if (fs.existsSync(config.zipsDir)) {
    const zips = await fsp.readdir(config.zipsDir);
    for (const name of zips) {
      await fsp.rm(path.join(config.zipsDir, name), { recursive: true, force: true });
    }
    log(`Zips removidos: ${config.zipsDir}`);
  }

  for (let n = config.openvid.partStart; n <= config.openvid.partEnd; n++) {
    const dir = config.openvid.partDir(n);
    if (fs.existsSync(dir)) {
      await fsp.rm(dir, { recursive: true, force: true });
      if (n >= fromPart) log(`Pasta removida: ${dir}`);
    }
  }
}

function resetSqlite(db, fromPart) {
  const deleted = db.prepare("DELETE FROM videos").run().changes;

  db.prepare(
    `
    UPDATE zip_parts SET
      status = 'skipped',
      zip_size = NULL,
      videos_extracted = 0,
      videos_converted = 0,
      error = NULL,
      updated_at = datetime('now')
    WHERE part_num < ?
  `
  ).run(fromPart);

  const resetParts = db
    .prepare(
      `
    UPDATE zip_parts SET
      status = 'pending',
      zip_size = NULL,
      videos_extracted = 0,
      videos_converted = 0,
      error = NULL,
      updated_at = datetime('now')
    WHERE part_num >= ?
  `
    )
    .run(fromPart).changes;

  const nextPart = db
    .prepare(
      `SELECT part_num FROM zip_parts WHERE status = 'pending' ORDER BY part_num LIMIT 1`
    )
    .get();

  log(`SQLite: ${deleted} vídeos removidos`);
  log(`SQLite: partes 0–${fromPart - 1} marcadas como skipped`);
  log(`SQLite: ${resetParts} partes (≥${fromPart}) resetadas para pending`);
  log(`Próxima parte: OpenVid_part${nextPart?.part_num ?? fromPart}`);

  return { deleted, resetParts, nextPart: nextPart?.part_num ?? fromPart };
}

async function cmdReset(db, args) {
  const fromPart = args.fromPart ?? 0;

  if (!Number.isInteger(fromPart) || fromPart < 0) {
    throw new Error(`--from-part inválido: ${fromPart}`);
  }

  if (!args.yes && !args.dryRun) {
    throw new Error(
      "Reset destrutivo — confirme com --yes (ou simule com --dry-run)"
    );
  }

  log("══════════════════════════════════════════");
  log(`RESET — começar do zip part${fromPart}`);
  log("══════════════════════════════════════════");

  if (args.dryRun) {
    const videos = db.prepare("SELECT COUNT(*) AS c FROM videos").get().c;
    const pg = db.prepare("SELECT COUNT(*) AS c FROM zip_parts WHERE status != 'skipped'").get().c;
    log(`[dry-run] Apagaria ${videos} vídeos do SQLite`);
    log(`[dry-run] Partes 0–${fromPart - 1} → skipped, ≥${fromPart} → pending`);
    if (!args.noPg) log("[dry-run] Apagaria public.videos no PostgreSQL");
    if (!args.keepData) log("[dry-run] Removeria zips e pastas OpenVid_part* em data/");
    return;
  }

  if (!args.noPg) {
    if (!config.databaseUrl) throw new Error("DATABASE_URL é obrigatório (ou use --no-pg)");
    await resetPostgres();
  }

  const stats = resetSqlite(db, fromPart);

  if (!args.keepData) {
    await cleanDataFiles(fromPart);
  }

  log("Reset concluído. Inicie com:");
  log(`  OPENVID_PART_START=${fromPart} node pipeline.js server`);
  log(`  # ou: node pipeline.js server --part ${stats.nextPart}`);

  return stats;
}

module.exports = { cmdReset, resetSqlite, resetPostgres, cleanDataFiles };
