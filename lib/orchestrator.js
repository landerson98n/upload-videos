"use strict";

const { config } = require("./config");
const { log, logDebug, sleep } = require("./utils");
const { logProgress, printStatusReport, logExecutiveSummary } = require("./stats");
const { countInPipeline, resolveBatchSize, countByStatus, countInPipelineForPart } = require("./batch");
const { Status } = require("./status");
const { cmdIndex } = require("./phases/index");
const { cmdHf, clearParquetLookupCache } = require("./phases/hf");
const { cmdUpload } = require("./phases/upload");
const { cmdEmbed } = require("./phases/embed");
const { cmdInsert } = require("./phases/insert");
const {
  DownloadCoordinator,
  prepareZipPart,
  cleanupPartFiles,
  listPendingZipParts,
} = require("./part-coordinator");

async function runPipelineBatch(db, args) {
  await cmdHf(db, args);
  await cmdUpload(db, args);
  await cmdEmbed(db, args);
  await cmdInsert(db, args);
}

async function cmdRun(db, args) {
  clearParquetLookupCache();
  logProgress(db, "Início run");

  const batchSize = resolveBatchSize(args);
  log(`Indexação (lotes de ${batchSize})…`);
  await cmdIndex(db, args);

  await runPipelineLoop(db, args);
}

async function runPipelineLoop(db, args) {
  const batchSize = resolveBatchSize(args);
  const sessionStartDone = countByStatus(db, Status.DONE);
  let pipelineBatch = 0;

  while (true) {
    const newDone = countByStatus(db, Status.DONE) - sessionStartDone;
    if (args.limit && newDone >= args.limit) break;

    const pending = countInPipeline(db);
    if (pending === 0) break;

    const remaining = args.limit ? args.limit - newDone : batchSize;
    const batchLimit = Math.min(batchSize, remaining, pending);
    if (batchLimit <= 0) break;

    pipelineBatch++;
    const batchArgs = { ...args, limit: batchLimit };
    logDebug(`Pipeline lote ${pipelineBatch} (${batchLimit} vídeos, ${pending} na fila)`);

    await runPipelineBatch(db, batchArgs);
    logExecutiveSummary(db, { sessionStartDone, phase: `lote ${pipelineBatch}` });

    const pendingAfter = countInPipeline(db);
    if (pendingAfter >= pending) {
      log("Nenhum progresso neste lote — encerrando.");
      break;
    }

    if (config.batch.delayMs > 0 && pendingAfter > 0) await sleep(config.batch.delayMs);
  }

  printStatusReport(db);
}

/** Processa vídeos já extraídos localmente (sem download de zips). */
async function cmdLocal(db, args) {
  const { getVideoDirs } = require("./config");
  const { cmdConvert } = require("./phases/retry");

  const dirs = getVideoDirs(args);
  if (dirs.length === 0) {
    throw new Error(
      "Informe a pasta com --dir ./OpenVid_part2 ou coloque OpenVid_part* na raiz do projeto"
    );
  }

  log("Modo local: pastas existentes");

  logDebug(`Pastas: ${dirs.join(", ")}`);

  if (config.ingest.convertMp4a && args.convert !== false) {
    logDebug("Conversão mp4a → mp4");
    await cmdConvert({ ...args, dir: args.dir || dirs.map((d) => d).join(",") });
  }

  clearParquetLookupCache();
  logProgress(db, "Início local");

  const batchSize = resolveBatchSize(args);
  log(`Indexação (lotes de ${batchSize})…`);
  await cmdIndex(db, args);

  await runPipelineLoop(db, args);
}

/**
 * Modo servidor inteligente:
 * - Prepara a parte atual (download + extract + index)
 * - Inicia download da próxima parte em paralelo durante HF/upload/embed/insert
 * - Aguarda download antes de preparar a próxima parte
 * - Remove zip e pasta extraída da parte concluída
 */
async function cmdServer(db, args) {
  const coordinator = new DownloadCoordinator(db);
  const sessionStartDone = countByStatus(db, Status.DONE);

  log("Modo servidor: pipeline automático por parte");
  logExecutiveSummary(db, { sessionStartDone, phase: "início" });

  const parts = listPendingZipParts(db, args.part ?? null);

  if (parts.length === 0 && countInPipeline(db) === 0) {
    log("Nenhuma parte pendente e fila vazia.");
    printStatusReport(db);
    return;
  }

  for (let i = 0; i < parts.length; i++) {
    const partNum = parts[i].part_num;
    const nextPartNum = parts[i + 1]?.part_num ?? null;

    if (args.limit && countByStatus(db, Status.DONE) - sessionStartDone >= args.limit) {
      log(`Limite desta sessão atingido: ${args.limit} novos no BD`);
      break;
    }

    try {
      await prepareZipPart(db, partNum, coordinator);
      logExecutiveSummary(db, { partNum, sessionStartDone, phase: "parte preparada" });
    } catch (err) {
      log(`Erro ao preparar part${partNum}: ${err.message}`);
      if (args.part != null) throw err;
      continue;
    }

    coordinator.startBackground(nextPartNum);
    clearParquetLookupCache();

    const partArgs = { ...args, part: partNum };
    let batchNum = 0;

    while (countInPipelineForPart(db, partNum) > 0) {
      const newDone = countByStatus(db, Status.DONE) - sessionStartDone;
      if (args.limit && newDone >= args.limit) {
        log(`Limite desta sessão atingido: ${args.limit} novos no BD`);
        printStatusReport(db);
        return;
      }

      const pending = countInPipelineForPart(db, partNum);
      const batchLimit = Math.min(resolveBatchSize(args), pending);
      batchNum++;

      logDebug(`Part${partNum} pipeline lote ${batchNum} (${batchLimit} vídeos)`);

      await runPipelineBatch(db, { ...partArgs, limit: batchLimit });
      logExecutiveSummary(db, { partNum, sessionStartDone, phase: `pipeline lote ${batchNum}` });

      const pendingAfter = countInPipelineForPart(db, partNum);
      if (pendingAfter >= pending) {
        log(`Sem progresso na part${partNum} — avançando para limpeza.`);
        break;
      }

      if (config.batch.delayMs > 0) await sleep(config.batch.delayMs);
    }

    await cleanupPartFiles(db, partNum);
    logExecutiveSummary(db, { partNum, sessionStartDone, phase: "parte concluída" });
  }

  printStatusReport(db);
}

module.exports = { cmdRun, cmdServer, cmdLocal, runPipelineBatch, runPipelineLoop };
