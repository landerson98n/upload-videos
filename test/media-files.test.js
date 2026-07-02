"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");
const { collectMediaFiles, countMediaFiles, matchesExtension } = require("../lib/media-files");

describe("media-files", () => {
  let tmpDir;

  before(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "media-files-"));
    await fsp.mkdir(path.join(tmpDir, "nested", "deep"), { recursive: true });
    await fsp.writeFile(path.join(tmpDir, "root.mp4"), "root");
    await fsp.writeFile(path.join(tmpDir, "nested", "sub.mp4"), "sub");
    await fsp.writeFile(path.join(tmpDir, "nested", "deep", "leaf.mp4a"), "leaf");
    await fsp.writeFile(path.join(tmpDir, "nested", "readme.txt"), "nope");
  });

  after(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it("detecta extensões de mídia", () => {
    assert.equal(matchesExtension("a.mp4", [".mp4"]), true);
    assert.equal(matchesExtension("a.MP4A", [".mp4a"]), true);
    assert.equal(matchesExtension("a.txt", [".mp4"]), false);
  });

  it("encontra mp4 em subpastas", async () => {
    const files = await collectMediaFiles(tmpDir, { extensions: [".mp4"] });
    assert.equal(files.length, 2);
    assert.deepEqual(
      files.map((f) => f.relativePath).sort(),
      ["nested/sub.mp4", "root.mp4"]
    );
    assert.equal(files[0].localPath.includes("root.mp4") || files[1].localPath.includes("root.mp4"), true);
  });

  it("conta arquivos recursivamente", async () => {
    const count = await countMediaFiles(tmpDir, [".mp4", ".mp4a"]);
    assert.equal(count, 3);
  });
});
