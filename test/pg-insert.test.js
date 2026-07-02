"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  isPgRetryableError,
  validateEmbedding,
  prepareInsertRow,
  embeddingToPgVector,
} = require("../lib/pg-insert");
const { buildConfig } = require("../lib/config");

describe("pg-insert", () => {
  it("não retenta erro de certificado SSL", () => {
    assert.equal(
      isPgRetryableError(new Error("self-signed certificate in certificate chain")),
      false
    );
  });

  it("retenta ECONNRESET", () => {
    const err = new Error("connection reset");
    err.code = "ECONNRESET";
    assert.equal(isPgRetryableError(err), true);
  });

  it("valida dimensão do embedding", () => {
    assert.throws(() => validateEmbedding([1, 2], 1536), /dimensão 2/);
    validateEmbedding(Array.from({ length: 1536 }, () => 0.1), 1536);
  });

  it("prepara linha com uuid e url válidos", () => {
    const config = buildConfig({});
    const row = {
      filename: "clip.mp4",
      uuid: "550e8400-e29b-41d4-a716-446655440000",
      caption: "Teste",
      cloudfront_url: "https://cdn.example.com/base_videos/clip.mp4",
      duration: 12.4,
      embedding_json: JSON.stringify(Array.from({ length: 1536 }, () => 0.01)),
      file_size: 1024,
    };
    const prepared = prepareInsertRow(row, config);
    assert.equal(prepared.duration, 12);
    assert.match(prepared.vectorLiteral, /^\[/);
  });

  it("embeddingToPgVector formata array", () => {
    assert.equal(embeddingToPgVector([1, 2]), "[1,2]");
  });
});
