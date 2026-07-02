"use strict";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { getPipelineStats } = require("../lib/stats");
const { Status } = require("../lib/status");

function openTestDb() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE videos (
      filename TEXT PRIMARY KEY,
      local_path TEXT NOT NULL,
      file_size INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      cloudfront_url TEXT,
      embedding_json TEXT,
      error TEXT
    );
    CREATE TABLE zip_parts (
      part_num INTEGER PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'pending',
      zip_size INTEGER,
      videos_extracted INTEGER DEFAULT 0
    );
  `);
  return db;
}

describe("stats", () => {
  let db;

  beforeEach(() => {
    db = openTestDb();
  });

  it("conta vídeos done e bytes", () => {
    db.prepare(`INSERT INTO videos (filename, local_path, file_size, status) VALUES (?, ?, ?, ?)`).run(
      "a.mp4",
      "/a.mp4",
      1000,
      Status.DONE
    );
    db.prepare(`INSERT INTO videos (filename, local_path, file_size, status) VALUES (?, ?, ?, ?)`).run(
      "b.mp4",
      "/b.mp4",
      2000,
      Status.PENDING
    );

    const stats = getPipelineStats(db);
    assert.equal(stats.inPg, 1);
    assert.equal(stats.totalVideos, 2);
    assert.equal(stats.pendingPipeline, 1);
    assert.match(stats.inPgGb, /GB/);
    db.close();
  });
});
