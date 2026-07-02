"use strict";

const { config } = require("../config");
const { touch, setError } = require("../db");
const { sleep, withRetry } = require("../utils");
const { forEachDbBatch } = require("../batch");
const { Status } = require("../status");

const EMBEDDING_DIM = 1536;

async function fetchEmbeddingsBatch(texts) {
  const res = await fetch(config.openai.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.openai.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ input: texts, model: config.openai.model, encoding_format: "float" }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`OpenAI HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  const data = await res.json();
  const items = (data.data || []).slice().sort((a, b) => a.index - b.index);
  if (items.length !== texts.length) {
    throw new Error(`Embedding batch incompleto: esperado ${texts.length}, recebeu ${items.length}`);
  }

  return items.map((item) => {
    if (!Array.isArray(item.embedding) || item.embedding.length !== EMBEDDING_DIM) {
      throw new Error(`Embedding inválido: ${item.embedding?.length} dims`);
    }
    return item.embedding;
  });
}

async function fetchEmbedding(text) {
  const [embedding] = await fetchEmbeddingsBatch([text]);
  return embedding;
}

async function cmdEmbed(db, args) {
  const apiBatchSize = config.openai.batchSize;

  await forEachDbBatch(db, args, {
    baseQuery: `SELECT filename, caption, embedding_json FROM videos WHERE status = '${Status.UPLOADED}' AND caption IS NOT NULL`,
    resumeClause: ` AND embedding_json IS NULL`,
    label: "Embed",
    initialTotals: { ok: 0, fail: 0 },
    async processBatch(rows, dbBatchNum) {
      let ok = 0;
      let fail = 0;

      for (let i = 0; i < rows.length; i += apiBatchSize) {
        const apiBatch = rows.slice(i, i + apiBatchSize);

        if (args.dryRun) {
          ok += apiBatch.length;
          continue;
        }

        try {
          const embeddings = await withRetry(
            () => fetchEmbeddingsBatch(apiBatch.map((r) => r.caption)),
            `OpenAI lote ${dbBatchNum}`,
            { maxAttempts: 6 }
          );

          const tx = db.transaction(() => {
            for (let j = 0; j < apiBatch.length; j++) {
              touch(db, apiBatch[j].filename, {
                status: Status.EMBEDDED,
                embedding_json: JSON.stringify(embeddings[j]),
                error: null,
              });
            }
          });
          tx();
          ok += apiBatch.length;
        } catch {
          for (const row of apiBatch) {
            try {
              const embedding = await withRetry(
                () => fetchEmbedding(row.caption),
                `OpenAI ${row.filename}`,
                { maxAttempts: 6 }
              );
              touch(db, row.filename, {
                status: Status.EMBEDDED,
                embedding_json: JSON.stringify(embedding),
                error: null,
              });
              ok++;
            } catch (rowErr) {
              setError(db, row.filename, Status.ERROR, `OpenAI: ${rowErr.message}`);
              fail++;
            }
            await sleep(200);
          }
        }

        if (i + apiBatchSize < rows.length) await sleep(config.openai.batchDelayMs);
      }

      return { ok, fail };
    },
  });
}

module.exports = { cmdEmbed, EMBEDDING_DIM };
