"use strict";

const fsp = require("fs/promises");
const path = require("path");
const { getVideoDirs } = require("../config");
const { log, logDebug } = require("../utils");
const { resolveBatchSize } = require("../batch");
const { Status } = require("../status");
const { classifyMedia } = require("../convert");
const { collectMediaFiles } = require("../media-files");

async function indexVideosInDir(db, videosDir, args = {}) {
  const insert = db.prepare(`
    INSERT INTO videos (filename, local_path, file_size, source_dir, status)
    VALUES (@filename, @local_path, @file_size, @source_dir, @status)
    ON CONFLICT(filename) DO NOTHING
  `);

  const batchSize = resolveBatchSize(args);
  let added = 0;
  let audioOnly = 0;
  let skippedDuplicate = 0;
  let batchNum = 0;
  const seenFilenames = new Set();

  let mediaFiles;
  try {
    mediaFiles = await collectMediaFiles(videosDir, { extensions: [".mp4"] });
    mediaFiles = mediaFiles.filter((f) => !f.filename.endsWith(".mp4a"));
  } catch {
    log(`Pasta ignorada (não existe): ${videosDir}`);
    return { added, audioOnly };
  }

  const inSubdirs = mediaFiles.filter((f) => f.relativePath.includes(path.sep)).length;

  for (let i = 0; i < mediaFiles.length; i += batchSize) {
    const batch = mediaFiles.slice(i, i + batchSize);
    batchNum++;
    logDebug(`Index lote ${batchNum}: ${batch.length} arquivos em ${path.basename(videosDir)}`);

    for (const file of batch) {
      if (seenFilenames.has(file.filename)) {
        skippedDuplicate++;
        logDebug(`Index ignorado (nome duplicado): ${file.relativePath}`);
        continue;
      }
      seenFilenames.add(file.filename);

      let stat;
      try {
        stat = await fsp.stat(file.localPath);
      } catch {
        continue;
      }
      if (stat.size === 0) continue;

      const media = await classifyMedia(file.localPath);
      let status = Status.PENDING;
      if (media.kind === "audio_only") {
        status = Status.AUDIO_ONLY;
        audioOnly++;
      }

      const info = insert.run({
        filename: file.filename,
        local_path: file.localPath,
        file_size: stat.size,
        source_dir: path.basename(videosDir),
        status,
      });
      if (info.changes) added++;
    }
  }

  const subdirNote = inSubdirs > 0 ? `, ${inSubdirs} em subpastas` : "";
  const dupNote = skippedDuplicate > 0 ? `, ${skippedDuplicate} duplicados ignorados` : "";
  log(
    `Index: ${added} novos em ${path.basename(videosDir)} (${mediaFiles.length} .mp4${subdirNote}${dupNote})`
  );
  return { added, audioOnly };
}

async function cmdIndex(db, args) {
  const dirs = getVideoDirs(args);

  if (dirs.length === 0) {
    throw new Error(
      "Nenhuma pasta de vídeos encontrada. Use --dir ./OpenVid_part2 ou VIDEOS_DIRS no .env"
    );
  }

  logDebug(`Indexando ${dirs.length} pasta(s): ${dirs.map((d) => path.basename(d)).join(", ")}`);

  let totalAdded = 0;
  let totalAudioOnly = 0;

  for (const videosDir of dirs) {
    const { added, audioOnly } = await indexVideosInDir(db, videosDir, args);
    totalAdded += added;
    totalAudioOnly += audioOnly;
  }

  if (totalAdded > 0) log(`Indexação concluída: ${totalAdded} vídeos novos`);
  return { added: totalAdded, audioOnly: totalAudioOnly };
}

module.exports = { cmdIndex, indexVideosInDir };
