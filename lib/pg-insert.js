"use strict";

const { sleep, logDebug } = require("./utils");

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const INSERT_SQL = `
  INSERT INTO public.videos (id, title, video_url, duration, title_embedding)
  VALUES ($1, $2, $3, $4, $5::vector)
  ON CONFLICT (id) DO NOTHING
`;

function embeddingToPgVector(embedding) {
  return `[${embedding.join(",")}]`;
}

function isPgRetryableError(err) {
  const code = err?.code;
  const msg = String(err?.message || err).toLowerCase();

  if (
    /self-signed|certificate|password authentication|permission denied|invalid input syntax|syntax error|violates check|violates not-null|role .* does not exist/.test(
      msg
    )
  ) {
    return false;
  }

  if (code && ["23505", "23514", "23502", "22P02", "42501", "28000", "28P01"].includes(code)) {
    return false;
  }

  if (["ECONNRESET", "EPIPE", "ETIMEDOUT", "ENOTFOUND", "ECONNREFUSED"].includes(code)) {
    return true;
  }
  if (
    code &&
    ["57P01", "57P03", "08006", "08001", "08003", "40001", "53300", "54001"].includes(code)
  ) {
    return true;
  }
  if (/connection terminated|timeout|too many connections|deadlock|could not connect|server closed/.test(msg)) {
    return true;
  }

  return false;
}

async function withPgRetry(fn, label, options = {}) {
  const maxAttempts = Math.max(1, options.maxAttempts || 2);
  let lastErr;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isPgRetryableError(err) || attempt === maxAttempts) {
        throw err;
      }
      const wait = Math.min(2000 * 2 ** (attempt - 1), 15000);
      logDebug(
        `${label} falhou (tentativa ${attempt}/${maxAttempts}): ${String(err.message || err).slice(0, 200)}. Retry em ${wait}ms`
      );
      await sleep(wait);
    }
  }

  throw lastErr;
}

function validateEmbedding(embedding, expectedDim) {
  if (!Array.isArray(embedding)) {
    throw new Error("embedding inválido: não é array");
  }
  if (embedding.length !== expectedDim) {
    throw new Error(`embedding inválido: dimensão ${embedding.length}, esperado ${expectedDim}`);
  }
  for (let i = 0; i < embedding.length; i++) {
    const n = Number(embedding[i]);
    if (!Number.isFinite(n)) {
      throw new Error(`embedding inválido: valor não numérico na posição ${i}`);
    }
  }
}

function sanitizeCaption(caption, maxLen = 4000) {
  const text = String(caption ?? "").trim();
  if (!text) return "Untitled";
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function sanitizeUrl(url) {
  const text = String(url ?? "").trim();
  if (!text.startsWith("https://")) {
    throw new Error("video_url inválida: deve ser HTTPS");
  }
  if (text.length > 2048) {
    throw new Error("video_url inválida: URL longa demais");
  }
  return text;
}

function prepareInsertRow(row, config) {
  const uuid = String(row.uuid ?? "").trim();
  if (!UUID_RE.test(uuid)) {
    throw new Error(`uuid inválido: ${uuid.slice(0, 36)}`);
  }

  const embedding = JSON.parse(row.embedding_json);
  validateEmbedding(embedding, config.pg.insert.embeddingDim);

  const duration = Math.max(1, Math.min(86400, Math.round(Number(row.duration) || 1)));

  return {
    filename: row.filename,
    uuid,
    caption: sanitizeCaption(row.caption, config.pg.insert.captionMaxLen),
    cloudfront_url: sanitizeUrl(row.cloudfront_url),
    duration,
    vectorLiteral: embeddingToPgVector(embedding),
    fileBytes: Number(row.file_size) || 0,
  };
}

function buildBatchInsertSql(rowCount) {
  const values = [];
  for (let i = 0; i < rowCount; i++) {
    const base = i * 5;
    values.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}::vector)`
    );
  }
  return `
    INSERT INTO public.videos (id, title, video_url, duration, title_embedding)
    VALUES ${values.join(", ")}
    ON CONFLICT (id) DO NOTHING
  `;
}

async function insertOne(client, prepared) {
  await client.query(INSERT_SQL, [
    prepared.uuid,
    prepared.caption,
    prepared.cloudfront_url,
    prepared.duration,
    prepared.vectorLiteral,
  ]);
}

async function insertPreparedBatch(client, preparedRows) {
  if (preparedRows.length === 0) return;

  if (preparedRows.length === 1) {
    await insertOne(client, preparedRows[0]);
    return;
  }

  const params = [];
  for (const row of preparedRows) {
    params.push(row.uuid, row.caption, row.cloudfront_url, row.duration, row.vectorLiteral);
  }
  await client.query(buildBatchInsertSql(preparedRows.length), params);
}

async function insertRowsSafely(client, rows, config, pgRetryOptions) {
  const prepared = [];
  const invalid = [];

  for (const row of rows) {
    try {
      prepared.push(prepareInsertRow(row, config));
    } catch (err) {
      invalid.push({ row, err });
    }
  }

  const inserted = [];

  if (prepared.length > 0) {
    try {
      await withPgRetry(
        async () => {
          await client.query("BEGIN");
          try {
            await insertPreparedBatch(client, prepared);
            await client.query("COMMIT");
          } catch (err) {
            await client.query("ROLLBACK");
            throw err;
          }
        },
        "PG batch insert",
        pgRetryOptions
      );
      inserted.push(...prepared);
    } catch (batchErr) {
      logDebug(
        `PG batch insert falhou (${prepared.length} vídeos), tentando um a um: ${String(batchErr.message || batchErr).slice(0, 200)}`
      );

      for (const item of prepared) {
        try {
          await withPgRetry(() => insertOne(client, item), `PG ${item.filename}`, pgRetryOptions);
          inserted.push(item);
        } catch (err) {
          invalid.push({ row: { filename: item.filename }, err });
        }
      }
    }
  }

  return { inserted, invalid };
}

module.exports = {
  INSERT_SQL,
  UUID_RE,
  embeddingToPgVector,
  isPgRetryableError,
  withPgRetry,
  validateEmbedding,
  sanitizeCaption,
  sanitizeUrl,
  prepareInsertRow,
  insertOne,
  insertRowsSafely,
};
