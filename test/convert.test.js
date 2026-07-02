"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isMp4aFile, outputPathFor, classifyMedia } = require("../lib/convert");
const { resolveStatusAfterRetry } = require("../lib/phases/retry");
const { Status } = require("../lib/status");

describe("convert", () => {
  it("detecta extensão .mp4a", () => {
    assert.equal(isMp4aFile("video.mp4a"), true);
    assert.equal(isMp4aFile("video.MP4A"), true);
    assert.equal(isMp4aFile("video.mp4"), false);
  });

  it("gera caminho de saída correto", () => {
    assert.equal(outputPathFor("/tmp/foo.mp4a"), "/tmp/foo.mp4");
    assert.equal(outputPathFor("/tmp/foo.mp4"), "/tmp/foo_converted.mp4");
  });

  it("classifica mp4a como needs_convert", async () => {
    const result = await classifyMedia("/fake/video.mp4a");
    assert.equal(result.kind, "needs_convert");
  });
});

describe("retry", () => {
  it("retoma no ponto correto do pipeline", () => {
    assert.equal(
      resolveStatusAfterRetry({
        caption: "x",
        cloudfront_url: "https://cf/x.mp4",
        uuid: "u",
        embedding_json: "[1]",
      }),
      Status.EMBEDDED
    );
    assert.equal(
      resolveStatusAfterRetry({
        caption: "x",
        cloudfront_url: "https://cf/x.mp4",
        uuid: "u",
      }),
      Status.UPLOADED
    );
    assert.equal(resolveStatusAfterRetry({ caption: "x" }), Status.HF_FOUND);
    assert.equal(resolveStatusAfterRetry({}), Status.PENDING);
  });
});

describe("status", () => {
  it("exporta constantes únicas", () => {
    const values = Object.values(Status);
    assert.equal(new Set(values).size, values.length);
    assert.equal(Status.AUDIO_ONLY, "audio_only");
  });
});
