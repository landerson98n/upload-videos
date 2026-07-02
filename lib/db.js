"use strict";

const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { config, ROOT } = require("./config");

const DB_PATH = process.env.PIPELINE_DB_PATH
  ? path.resolve(process.env.PIPELINE_DB_PATH)
  : path.join(ROOT, "pipeline.db");

function openDb() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.zipsDir, { recursive: true });

  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS videos (
      filename       TEXT PRIMARY KEY,
      local_path     TEXT NOT NULL,
      file_size      INTEGER,
      status         TEXT NOT NULL DEFAULT 'pending',
      uuid           TEXT,
      s3_key         TEXT,
      cloudfront_url TEXT,
      caption        TEXT,
      duration       REAL,
      aesthetic_score REAL,
      motion_score   REAL,
      temporal_consistency_score REAL,
      camera_motion  TEXT,
      frame          INTEGER,
      fps            REAL,
      embedding_json TEXT,
      video_codec    TEXT,
      source_dir     TEXT,
      error          TEXT,
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_videos_status ON videos(status);

    CREATE TABLE IF NOT EXISTS zip_parts (
      part_num         INTEGER PRIMARY KEY,
      zip_url          TEXT NOT NULL,
      zip_path         TEXT,
      zip_size         INTEGER,
      status           TEXT NOT NULL DEFAULT 'pending',
      videos_extracted INTEGER DEFAULT 0,
      videos_converted INTEGER DEFAULT 0,
      error            TEXT,
      updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_zip_parts_status ON zip_parts(status);
  `);

  migrateVideosColumns(db);
  seedZipParts(db);
  return db;
}

function migrateVideosColumns(db) {
  const cols = db.prepare("PRAGMA table_info(videos)").all().map((c) => c.name);
  if (!cols.includes("video_codec")) {
    db.exec("ALTER TABLE videos ADD COLUMN video_codec TEXT");
  }
  if (!cols.includes("source_dir")) {
    db.exec("ALTER TABLE videos ADD COLUMN source_dir TEXT");
  }
}

function seedZipParts(db) {
  const insert = db.prepare(`
    INSERT INTO zip_parts (part_num, zip_url, zip_path, status)
    VALUES (@part_num, @zip_url, @zip_path, 'pending')
    ON CONFLICT(part_num) DO NOTHING
  `);

  const tx = db.transaction(() => {
    for (let n = config.openvid.partStart; n <= config.openvid.partEnd; n++) {
      insert.run({
        part_num: n,
        zip_url: config.openvid.zipUrl(n),
        zip_path: config.openvid.zipPath(n),
      });
    }
  });
  tx();
}

function touchZipPart(db, partNum, fields) {
  const keys = Object.keys(fields);
  const sets = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(
    `UPDATE zip_parts SET ${sets}, updated_at = datetime('now') WHERE part_num = @part_num`
  ).run({ part_num: partNum, ...fields });
}

function touch(db, filename, fields) {
  const keys = Object.keys(fields);
  const sets = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(
    `UPDATE videos SET ${sets}, updated_at = datetime('now') WHERE filename = @filename`
  ).run({ filename, ...fields });
}

function setError(db, filename, status, error) {
  touch(db, filename, { status, error: String(error).slice(0, 2000) });
}

function getNextZipPart(db) {
  return db
    .prepare(
      `SELECT * FROM zip_parts WHERE status NOT IN ('done', 'skipped') ORDER BY part_num LIMIT 1`
    )
    .get();
}

module.exports = {
  DB_PATH,
  openDb,
  touch,
  setError,
  touchZipPart,
  getNextZipPart,
};
