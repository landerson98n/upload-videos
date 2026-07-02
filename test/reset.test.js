"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { resetSqlite } = require("../lib/phases/reset");

describe("reset", () => {
  it("marca partes anteriores como skipped e reinicia a partir de N", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE videos (filename TEXT PRIMARY KEY, status TEXT);
      CREATE TABLE zip_parts (
        part_num INTEGER PRIMARY KEY,
        zip_url TEXT,
        zip_path TEXT,
        status TEXT,
        zip_size INTEGER,
        videos_extracted INTEGER DEFAULT 0,
        videos_converted INTEGER DEFAULT 0,
        error TEXT,
        updated_at TEXT
      );
    `);
    for (let n = 0; n <= 5; n++) {
      db.prepare(
        "INSERT INTO zip_parts (part_num, zip_url, zip_path, status) VALUES (?, 'u', 'p', 'done')"
      ).run(n);
    }
    db.prepare("INSERT INTO videos (filename, status) VALUES ('a.mp4', 'done')").run();

    const { deleted, nextPart } = resetSqlite(db, 3);
    assert.equal(deleted, 1);
    assert.equal(nextPart, 3);
    assert.equal(db.prepare("SELECT status FROM zip_parts WHERE part_num = 2").get().status, "skipped");
    assert.equal(db.prepare("SELECT status FROM zip_parts WHERE part_num = 3").get().status, "pending");
  });
});
