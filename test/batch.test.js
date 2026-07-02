"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { partFilterClause, partSourceDir } = require("../lib/batch");

describe("batch part filter", () => {
  it("filtra por part", () => {
    assert.equal(partFilterClause({ part: 100 }), " AND source_dir = 'OpenVid_part100'");
    assert.equal(partFilterClause({}), "");
  });

  it("partSourceDir", () => {
    assert.equal(partSourceDir(3), "OpenVid_part3");
  });
});
