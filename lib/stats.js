"use strict";

const { config } = require("./config");
const { formatBytes, formatGb, log, logDebug } = require("./utils");
const { Status, PIPELINE_ACTIVE, sqlIn } = require("./status");
const { isDebugLog } = require("./logger");

function getPipelineStats(db) {
  const byStatus = db
    .prepare(`SELECT status, COUNT(*) AS c, COALESCE(SUM(file_size), 0) AS bytes FROM videos GROUP BY status`)
    .all();

  const statusMap = Object.fromEntries(byStatus.map((r) => [r.status, { count: r.c, bytes: r.bytes }]));

  const total = db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(file_size), 0) AS bytes FROM videos").get();
  const done = statusMap[Status.DONE] || { count: 0, bytes: 0 };
  const uploaded = statusMap[Status.UPLOADED] || { count: 0, bytes: 0 };
  const embedded = statusMap[Status.EMBEDDED] || { count: 0, bytes: 0 };
  const inPg = done.count;
  const inPgBytes = done.bytes;

  const zipParts = db
    .prepare(
      `SELECT status, COUNT(*) AS c, COALESCE(SUM(zip_size), 0) AS bytes, COALESCE(SUM(videos_extracted), 0) AS videos
       FROM zip_parts GROUP BY status`
    )
    .all();

  const zipTotal = db
    .prepare(
      `SELECT COUNT(*) AS parts, COALESCE(SUM(zip_size), 0) AS bytes, COALESCE(SUM(videos_extracted), 0) AS videos
       FROM zip_parts WHERE status IN ('extracted', 'done')`
    )
    .get();

  const pendingPipeline = db
    .prepare(`SELECT COUNT(*) AS c FROM videos WHERE status IN (${sqlIn(PIPELINE_ACTIVE)})`)
    .get().c;

  return {
    byStatus: statusMap,
    totalVideos: total.c,
    totalBytes: total.bytes,
    totalGb: formatGb(total.bytes),
    inPg,
    inPgBytes,
    inPgGb: formatGb(inPgBytes),
    readyForPg: (embedded.count || 0) + (uploaded.count || 0),
    pendingPipeline,
    zipParts,
    zipExtracted: zipTotal,
  };
}

function logProgress(db, label) {
  logExecutiveSummary(db, { label });
}

/**
 * Linha única para liderança/ops — métricas que importam.
 */
function logExecutiveSummary(db, ctx = {}) {
  const s = getPipelineStats(db);
  const errors = s.byStatus[Status.ERROR]?.count || 0;
  const partsDone = db.prepare(`SELECT COUNT(*) AS c FROM zip_parts WHERE status = 'done'`).get().c;
  const partsTotal = db
    .prepare(`SELECT COUNT(*) AS c FROM zip_parts WHERE status NOT IN ('skipped')`)
    .get().c;

  let partSegment = "";
  if (ctx.partNum != null) {
    const dir = config.openvid.partDirName(ctx.partNum);
    const row = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done,
           COUNT(*) AS total
         FROM videos WHERE source_dir = ?`
      )
      .get(dir);
    partSegment = `Part ${ctx.partNum}: ${row.done || 0}/${row.total || 0} no BD | `;
  }

  const sessionNew =
    ctx.sessionStartDone != null ? Math.max(0, s.inPg - ctx.sessionStartDone) : null;
  const sessionSegment =
    sessionNew != null && sessionNew > 0 ? ` (+${sessionNew} nesta sessão)` : "";

  const phaseSegment = ctx.phase ? ` | ${ctx.phase}` : "";
  const prefix = ctx.label ? `${ctx.label} — ` : "";

  log(
    `${prefix}[RESUMO] ${partSegment}PostgreSQL: ${s.inPg} vídeos${sessionSegment} (${s.inPgGb}) | Fila: ${s.pendingPipeline} | Erros: ${errors} | Partes concluídas: ${partsDone}/${partsTotal}${phaseSegment}`
  );
}

function printStatusReport(db) {
  const s = getPipelineStats(db);
  const errors = s.byStatus[Status.ERROR]?.count || 0;
  const partsDone = db.prepare(`SELECT COUNT(*) AS c FROM zip_parts WHERE status = 'done'`).get().c;
  const partsTotal = db
    .prepare(`SELECT COUNT(*) AS c FROM zip_parts WHERE status NOT IN ('skipped')`)
    .get().c;

  console.log("\n══════════════════════════════════════════════════");
  console.log("  RESUMO DO PIPELINE");
  console.log("══════════════════════════════════════════════════");
  console.log(`  Vídeos no PostgreSQL:         ${s.inPg}  (${s.inPgGb})`);
  console.log(`  Na fila de processamento:     ${s.pendingPipeline}`);
  console.log(`  Erros:                        ${errors}`);
  console.log(`  Partes concluídas:            ${partsDone} / ${partsTotal}`);
  console.log(`  Total indexados (SQLite):     ${s.totalVideos}  (${s.totalGb})`);
  logDebug("\n--- Por status ---");
  if (isDebugLog()) {
    for (const [status, info] of Object.entries(s.byStatus).sort()) {
      console.log(`  ${status.padEnd(22)} ${String(info.count).padStart(7)}  (${formatGb(info.bytes)})`);
    }
  } else {
    const highlights = [
      [Status.DONE, "no PostgreSQL"],
      [Status.HF_FOUND, "aguardando upload"],
      [Status.UPLOADED, "aguardando embed"],
      [Status.EMBEDDED, "aguardando insert PG"],
      [Status.ERROR, "erros"],
      [Status.PENDING, "pendentes HF"],
    ];
    for (const [st, label] of highlights) {
      const info = s.byStatus[st];
      if (info?.count) console.log(`  ${label.padEnd(22)} ${String(info.count).padStart(7)}`);
    }
  }

  const byPart = db
    .prepare(
      `SELECT COALESCE(source_dir, '(sem parte)') AS part, COUNT(*) AS c,
              COALESCE(SUM(file_size), 0) AS bytes
       FROM videos GROUP BY source_dir ORDER BY part`
    )
    .all();

  if (byPart.length && isDebugLog()) {
    console.log("\n--- Por pasta ---");
    for (const r of byPart) {
      console.log(`  ${r.part.padEnd(22)} ${String(r.c).padStart(7)}  (${formatGb(r.bytes)})`);
    }
  }

  const zipRows = db
    .prepare(
      `SELECT part_num, status, zip_size, videos_extracted FROM zip_parts ORDER BY part_num`
    )
    .all();

  if (zipRows.length && isDebugLog()) {
    const zipSummary = db
      .prepare(`SELECT status, COUNT(*) AS c FROM zip_parts GROUP BY status ORDER BY status`)
      .all();

    console.log("\n--- Partes OpenVid (zips) ---");
    for (const r of zipSummary) {
      console.log(`  ${r.status.padEnd(12)} ${r.c} partes`);
    }

    const active = zipRows.filter((r) => r.status !== "pending" && r.status !== "done");
    if (active.length) {
      console.log("\n  Em andamento:");
      for (const r of active.slice(0, 20)) {
        const size = r.zip_size ? formatBytes(r.zip_size) : "—";
        console.log(
          `    part${String(r.part_num).padStart(3)}  ${r.status.padEnd(12)}  ${size.padStart(10)}  ${r.videos_extracted || 0} vídeos`
        );
      }
      if (active.length > 20) console.log(`    … e mais ${active.length - 20} partes`);
    }
  }
  console.log("══════════════════════════════════════════════════\n");
}

module.exports = { getPipelineStats, logProgress, logExecutiveSummary, printStatusReport, formatBytes, formatGb };
