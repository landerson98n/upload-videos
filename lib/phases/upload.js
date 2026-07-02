"use strict";

const fsp = require("fs/promises");
const crypto = require("crypto");
const { createReadStream } = require("fs");
const { S3Client, HeadObjectCommand } = require("@aws-sdk/client-s3");
const { Upload } = require("@aws-sdk/lib-storage");
const { NodeHttpHandler } = require("@smithy/node-http-handler");
const { config } = require("../config");
const { touch, setError } = require("../db");
const { log, logDebug, withRetry, formatGb } = require("../utils");
const { forEachDbBatch, mapPool } = require("../batch");
const { Status } = require("../status");
const { prepareVideoForUpload, createRifeSemaphore } = require("../../rife-extend");

function buildS3Key(uuid) {
  return `${config.aws.prefix}${uuid}.mp4`;
}

function buildCloudfrontUrl(uuid) {
  return `${config.cloudfrontBase}/${uuid}.mp4`;
}

function getS3Client() {
  return new S3Client({
    region: config.aws.region,
    credentials: {
      accessKeyId: config.aws.accessKeyId,
      secretAccessKey: config.aws.secretAccessKey,
    },
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 30_000,
      requestTimeout: 300_000,
    }),
    maxAttempts: 3,
  });
}

async function uploadToS3(client, localPath, s3Key) {
  const upload = new Upload({
    client,
    params: {
      Bucket: config.aws.bucket,
      Key: s3Key,
      Body: createReadStream(localPath),
      ContentType: "video/mp4",
    },
    queueSize: 4,
    partSize: 8 * 1024 * 1024,
    leavePartsOnError: false,
  });
  await upload.done();
}

async function localFileExists(localPath) {
  try {
    await fsp.access(localPath);
    return true;
  } catch {
    return false;
  }
}

async function cmdUpload(db, args) {
  const client = getS3Client();
  const rifeSemaphore = createRifeSemaphore();

  const { batchNum, totalProcessed, totals } = await forEachDbBatch(db, args, {
    baseQuery: `SELECT filename, local_path, uuid, s3_key, duration FROM videos WHERE status = '${Status.HF_FOUND}'`,
    resumeClause: ` AND cloudfront_url IS NULL`,
    label: "Upload S3",
    initialTotals: { ok: 0, fail: 0, extended: 0, bytes: 0 },
    async processBatch(rows, batchNum) {
      let ok = 0;
      let fail = 0;
      let extended = 0;
      let bytes = 0;

      await mapPool(rows, config.concurrency.upload, async (row) => {
        const uuid = row.uuid || crypto.randomUUID();
        const s3Key = row.s3_key || buildS3Key(uuid);
        const cloudfrontUrl = buildCloudfrontUrl(uuid);

        if (args.dryRun) {
          log(`[dry-run] upload ${row.filename} → s3://${config.aws.bucket}/${s3Key}`);
          return;
        }

        try {
          if (!(await localFileExists(row.local_path))) {
            setError(db, row.filename, Status.MISSING_FILE, `Arquivo não encontrado: ${row.local_path}`);
            fail++;
            return;
          }

          if (row.uuid && row.s3_key) {
            try {
              await client.send(new HeadObjectCommand({ Bucket: config.aws.bucket, Key: s3Key }));
              touch(db, row.filename, {
                status: Status.UPLOADED,
                cloudfront_url: cloudfrontUrl,
                error: null,
              });
              ok++;
              return;
            } catch {
              /* segue upload */
            }
          }

          let uploadPath = row.local_path;
          let uploadDuration = row.duration;

          await rifeSemaphore.acquire();
          try {
            const prepared = await prepareVideoForUpload(row.local_path, row.filename, {
              root: config.root,
              log,
            });
            uploadPath = prepared.uploadPath;
            uploadDuration = prepared.duration;
            if (prepared.extended) extended++;
          } finally {
            rifeSemaphore.release();
          }

          await withRetry(() => uploadToS3(client, uploadPath, s3Key), `S3 ${row.filename}`);

          const uploadStat = await fsp.stat(uploadPath);
          bytes += uploadStat.size;

          const fields = {
            status: Status.UPLOADED,
            uuid,
            s3_key: s3Key,
            cloudfront_url: cloudfrontUrl,
            error: null,
          };
          if (uploadDuration != null) fields.duration = uploadDuration;
          touch(db, row.filename, fields);
          ok++;
        } catch (err) {
          setError(db, row.filename, Status.ERROR, `S3: ${err.message}`);
          fail++;
        }
      });

      logDebug(`Upload lote ${batchNum}: ${ok} ok (${formatGb(bytes)}), ${fail} erros, ${extended} estendidos`);
      return { ok, fail, extended, bytes };
    },
  });

  if (batchNum === 0) logDebug("Upload S3: nenhum vídeo pendente");
  else logDebug(`Upload S3: ${totals.ok} vídeos (${formatGb(totals.bytes || 0)})`);
}

module.exports = { cmdUpload, uploadToS3, getS3Client };
