"use strict";

const fsp = require("fs/promises");
const { config } = require("./config");
const { touchZipPart } = require("./db");
const { downloadZip, extractZip, convertPart, indexPartVideos } = require("./ingest");
const { log, logDebug } = require("./utils");

const READY_STATUSES = new Set(["downloaded", "extracting", "extracted", "processing", "done"]);

class DownloadCoordinator {
  constructor(db) {
    this.db = db;
    /** @type {Map<number, Promise<number>>} */
    this.jobs = new Map();
  }

  getRow(partNum) {
    return this.db.prepare("SELECT * FROM zip_parts WHERE part_num = ?").get(partNum);
  }

  isDownloadReady(partNum) {
    const row = this.getRow(partNum);
    return row && READY_STATUSES.has(row.status);
  }

  startBackground(partNum) {
    if (partNum == null || this.isDownloadReady(partNum) || this.jobs.has(partNum)) {
      return this.jobs.get(partNum) || null;
    }

    log(`Download paralelo iniciado: OpenVid_part${partNum}.zip`);
    const job = downloadZip(this.db, partNum)
      .catch((err) => {
        touchZipPart(this.db, partNum, { status: "error", error: String(err.message).slice(0, 500) });
        throw err;
      })
      .finally(() => {
        this.jobs.delete(partNum);
      });

    this.jobs.set(partNum, job);
    return job;
  }

  async ensureDownloaded(partNum) {
    if (this.isDownloadReady(partNum)) return;

    const job = this.jobs.get(partNum);
    if (job) {
      log(`Aguardando download: OpenVid_part${partNum}.zip`);
      await job;
      return;
    }

    await downloadZip(this.db, partNum);
  }
}

async function prepareZipPart(db, partNum, coordinator = null) {
  log(`Preparando OpenVid_part${partNum} (download → extract → index)…`);

  if (coordinator) await coordinator.ensureDownloaded(partNum);
  else {
    const row = db.prepare("SELECT status FROM zip_parts WHERE part_num = ?").get(partNum);
    if (!READY_STATUSES.has(row?.status || "pending")) {
      await downloadZip(db, partNum);
    }
  }

  const row = db.prepare("SELECT status FROM zip_parts WHERE part_num = ?").get(partNum);
  const status = row?.status || "pending";

  if (!["extracted", "processing", "done"].includes(status)) {
    if (status !== "extracted") await extractZip(db, partNum);
    await convertPart(db, partNum);
    await indexPartVideos(db, partNum);
    touchZipPart(db, partNum, { status: "extracted", error: null });
  }

  const count = db
    .prepare("SELECT COUNT(*) AS c FROM videos WHERE source_dir = ?")
    .get(config.openvid.partDirName(partNum)).c;

  log(`Part${partNum} pronta: ${count} vídeos indexados`);
  return count;
}

async function cleanupPartFiles(db, partNum) {
  const row = db.prepare("SELECT * FROM zip_parts WHERE part_num = ?").get(partNum);
  const zipPath = row?.zip_path || config.openvid.zipPath(partNum);
  const extractDir = config.openvid.partDir(partNum);

  await fsp.unlink(zipPath).catch(() => {});
  await fsp.unlink(`${zipPath}.partial`).catch(() => {});

  if (config.ingest.deletePartDirAfterPipeline) {
    await fsp.rm(extractDir, { recursive: true, force: true }).catch(() => {});
    logDebug(`Pasta extraída removida: ${extractDir}`);
  }

  touchZipPart(db, partNum, { status: "done", error: null });
  log(`Part${partNum} arquivada (disco liberado)`);
}

function listPendingZipParts(db, partNum = null) {
  if (partNum != null) {
    const row = db.prepare("SELECT * FROM zip_parts WHERE part_num = ?").get(partNum);
    return row ? [row] : [];
  }

  return db
    .prepare(
      `SELECT * FROM zip_parts WHERE status NOT IN ('done', 'skipped') ORDER BY part_num`
    )
    .all();
}

module.exports = {
  DownloadCoordinator,
  prepareZipPart,
  cleanupPartFiles,
  listPendingZipParts,
};
