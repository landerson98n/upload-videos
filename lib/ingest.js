"use strict";

const fsp = require("fs/promises");
const path = require("path");
const { pipeline } = require("stream/promises");
const { Readable } = require("stream");
const { createWriteStream } = require("fs");
const { spawn } = require("child_process");
const { config } = require("./config");
const { touchZipPart } = require("./db");
const { convertPartDir } = require("./convert");
const { indexVideosInDir } = require("./phases/index");
const { countMediaFiles, collectMediaFiles } = require("./media-files");
const { formatBytes, formatGb, log, logDebug, sleep, withRetry, commandExists } = require("./utils");
const { logProgress } = require("./stats");

async function downloadWithWget(url, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const partial = `${dest}.partial`;

  const args = ["-c", "-O", partial, url];
  await new Promise((resolve, reject) => {
    const child = spawn("wget", args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`wget saiu com código ${code}`));
    });
  });

  await fsp.rename(partial, dest);
}

async function writeStreamWithBackpressure(stream, chunk) {
  if (stream.write(chunk)) return;
  await new Promise((resolve) => stream.once("drain", resolve));
}

async function downloadWithFetch(url, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const partial = `${dest}.partial`;

  const res = await withRetry(async () => {
    const headers = {};
    try {
      const stat = await fsp.stat(partial);
      if (stat.size > 0) headers.Range = `bytes=${stat.size}-`;
    } catch {
      /* sem partial */
    }
    const r = await fetch(url, { headers });
    if (r.status === 416) {
      try {
        await fsp.stat(partial);
        return { complete: true };
      } catch {
        /* continua */
      }
    }
    if (!r.ok && r.status !== 206) throw new Error(`Download HTTP ${r.status}`);
    return { response: r, complete: false };
  }, `download ${path.basename(dest)}`);

  if (res.complete) {
    await fsp.rename(partial, dest);
    return;
  }

  const r = res.response;
  let mode = "w";
  try {
    const stat = await fsp.stat(partial);
    if (r.status === 206 && stat.size > 0) mode = "a";
    else if (mode === "w") await fsp.unlink(partial).catch(() => {});
  } catch {
    /* novo arquivo */
  }

  const file = createWriteStream(partial, { flags: mode });
  let received = mode === "a" ? (await fsp.stat(partial)).size : 0;

  const body = r.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      await writeStreamWithBackpressure(file, chunk);
      received += chunk.length;
      if (received % (100 * 1024 * 1024) < chunk.length) {
        logDebug(`  … ${path.basename(dest)}: ${formatBytes(received)} baixados`);
      }
    }
    await new Promise((resolve, reject) => {
      file.end((err) => (err ? reject(err) : resolve()));
    });
  } else if (body) {
    const nodeStream = Readable.fromWeb(body);
    await pipeline(nodeStream, file);
    received = (await fsp.stat(partial)).size;
  } else {
    throw new Error("Resposta sem body");
  }

  await fsp.rename(partial, dest);
}

async function downloadZip(db, partNum) {
  const row = db.prepare("SELECT * FROM zip_parts WHERE part_num = ?").get(partNum);
  if (!row) throw new Error(`Parte ${partNum} não registrada`);

  const dest = row.zip_path || config.openvid.zipPath(partNum);
  const url = row.zip_url || config.openvid.zipUrl(partNum);

  try {
    const stat = await fsp.stat(dest);
    if (stat.size > 0) {
      touchZipPart(db, partNum, {
        status: "downloaded",
        zip_path: dest,
        zip_size: stat.size,
        error: null,
      });
      logDebug(`Zip part${partNum} já baixado: ${formatBytes(stat.size)}`);
      return stat.size;
    }
  } catch {
    /* baixar */
  }

  touchZipPart(db, partNum, { status: "downloading", zip_path: dest, error: null });
  log(`Download iniciado: OpenVid_part${partNum}.zip`);
  logDebug(`  URL: ${url}`);

  const useWget = config.ingest.useWget && (await commandExists("wget"));
  if (useWget) await downloadWithWget(url, dest);
  else await downloadWithFetch(url, dest);

  const stat = await fsp.stat(dest);
  touchZipPart(db, partNum, { status: "downloaded", zip_size: stat.size, error: null });
  log(`Download concluído: OpenVid_part${partNum}.zip (${formatBytes(stat.size)})`);
  logProgress(db, `Após download part${partNum}`);
  return stat.size;
}

async function extractZip(db, partNum) {
  const row = db.prepare("SELECT * FROM zip_parts WHERE part_num = ?").get(partNum);
  const zipPath = row?.zip_path || config.openvid.zipPath(partNum);
  const extractDir = config.openvid.partDir(partNum);

  try {
    await fsp.access(zipPath);
  } catch {
    throw new Error(`Zip não encontrado: ${zipPath}`);
  }

  let existingMp4 = 0;
  try {
    existingMp4 = await countMediaFiles(extractDir, [".mp4", ".mp4a", ".MP4A"]);
  } catch {
    existingMp4 = 0;
  }

  if (existingMp4 > 0 && row?.status === "extracted") {
    logDebug(`Part${partNum} já extraída: ${existingMp4} arquivos em ${extractDir}`);
    return existingMp4;
  }

  touchZipPart(db, partNum, { status: "extracting", error: null });
  await fsp.mkdir(extractDir, { recursive: true });

  log(`Extraindo OpenVid_part${partNum}…`);
  logDebug(`  → ${extractDir}`);

  const hasUnzip = await commandExists("unzip");
  if (hasUnzip) {
    await new Promise((resolve, reject) => {
      const child = spawn("unzip", ["-o", "-q", zipPath, "-d", extractDir], { stdio: "inherit" });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`unzip saiu com código ${code}`));
      });
    });
  } else {
    await new Promise((resolve, reject) => {
      const child = spawn("7z", ["x", zipPath, `-o${extractDir}`, "-y"], { stdio: "inherit" });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`7z saiu com código ${code}. Instale unzip ou p7zip.`));
      });
    });
  }

  const files = await collectMediaFiles(extractDir, {
    extensions: [".mp4", ".mp4a", ".MP4A"],
  });

  let totalBytes = 0;
  for (const file of files) {
    try {
      totalBytes += (await fsp.stat(file.localPath)).size;
    } catch {
      /* skip */
    }
  }

  touchZipPart(db, partNum, {
    status: "extracted",
    videos_extracted: files.length,
    error: null,
  });

  log(`Extração concluída: part${partNum} — ${files.length} vídeos (${formatGb(totalBytes)})`);

  if (config.ingest.deleteZipAfterExtract) {
    await fsp.unlink(zipPath).catch(() => {});
    logDebug(`Zip removido após extração: ${zipPath}`);
  }

  logProgress(db, `Após extração part${partNum}`);
  return files.length;
}

async function convertPart(db, partNum) {
  if (!config.ingest.convertMp4a) return { converted: 0, skipped: 0, failed: 0, bytes: 0 };

  const extractDir = config.openvid.partDir(partNum);
  logDebug(`Convertendo mp4a → mp4 em part${partNum}…`);

  const result = await convertPartDir(extractDir, {
    onProgress({ converted, total }) {
      if (converted % 50 === 0 && converted > 0) {
        logDebug(`  part${partNum}: ${converted}/${total} convertidos`);
      }
    },
  });

  touchZipPart(db, partNum, { videos_converted: result.converted, error: null });
  if (result.converted > 0 || result.failed > 0) {
    log(
      `Conversão part${partNum}: ${result.converted} convertidos, ${result.failed} erros, ${result.skipped} ok`
    );
  }
  return result;
}

async function indexPartVideos(db, partNum) {
  const extractDir = config.openvid.partDir(partNum);
  const { added, audioOnly } = await indexVideosInDir(db, extractDir);
  logDebug(`Index part${partNum}: ${added} novos (${audioOnly} audio-only)`);
  return added;
}

async function processZipPart(db, partNum, coordinator = null) {
  const { prepareZipPart } = require("./part-coordinator");
  const added = await prepareZipPart(db, partNum, coordinator);
  touchZipPart(db, partNum, { status: "extracted", error: null });
  logProgress(db, `Part${partNum} concluída (ingest)`);
  return { partNum, added };
}

async function cmdIngest(db, args) {
  const parts = db
    .prepare(
      `SELECT part_num, status FROM zip_parts WHERE status NOT IN ('done', 'skipped') ORDER BY part_num`
    )
    .all();

  if (parts.length === 0) {
    log("Todas as partes já foram ingeridas.");
    logProgress(db, "Ingest");
    return;
  }

  const limit = args.limit ?? parts.length;
  let processed = 0;

  for (const part of parts) {
    if (processed >= limit) break;
    await processZipPart(db, part.part_num);
    processed++;
    if (config.batch.delayMs > 0 && processed < limit) await sleep(config.batch.delayMs);
  }

  log(`Ingest concluído: ${processed} parte(s) processada(s)`);
  logProgress(db, "Ingest final");
}

async function cmdDownload(db, args) {
  if (args.part != null) {
    await downloadZip(db, args.part);
    return;
  }

  const parts = db
    .prepare(
      `SELECT part_num FROM zip_parts WHERE status IN ('pending', 'downloading') ORDER BY part_num`
    )
    .all();

  const limit = args.limit ?? parts.length;
  for (let i = 0; i < Math.min(limit, parts.length); i++) {
    await downloadZip(db, parts[i].part_num);
  }
}

async function cmdExtract(db, args) {
  if (args.part != null) {
    await extractZip(db, args.part);
    if (config.ingest.convertMp4a) await convertPart(db, args.part);
    await indexPartVideos(db, args.part);
    touchZipPart(db, args.part, { status: "done" });
    return;
  }

  const parts = db
    .prepare(`SELECT part_num FROM zip_parts WHERE status = 'downloaded' ORDER BY part_num`)
    .all();

  const limit = args.limit ?? parts.length;
  for (let i = 0; i < Math.min(limit, parts.length); i++) {
    await extractZip(db, parts[i].part_num);
    if (config.ingest.convertMp4a) await convertPart(db, parts[i].part_num);
    await indexPartVideos(db, parts[i].part_num);
    touchZipPart(db, parts[i].part_num, { status: "done" });
  }
}

module.exports = {
  downloadZip,
  extractZip,
  convertPart,
  indexPartVideos,
  processZipPart,
  cmdIngest,
  cmdDownload,
  cmdExtract,
};
