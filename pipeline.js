#!/usr/bin/env node
"use strict";

require("dotenv").config();

const { resolveRifePaths } = require("./rife-extend");
const { config, validateConfig, assertTools } = require("./lib/config");
const { openDb } = require("./lib/db");
const { closePgPool } = require("./lib/pg-pool");
const { printStatusReport } = require("./lib/stats");
const { cmdIngest, cmdDownload, cmdExtract, processZipPart } = require("./lib/ingest");
const { cmdIndex } = require("./lib/phases/index");
const { cmdHf } = require("./lib/phases/hf");
const { cmdUpload } = require("./lib/phases/upload");
const { cmdEmbed } = require("./lib/phases/embed");
const { cmdInsert } = require("./lib/phases/insert");
const { cmdRetry, cmdConvert } = require("./lib/phases/retry");
const { cmdReset } = require("./lib/phases/reset");
const { cmdRun, cmdServer, cmdLocal } = require("./lib/orchestrator");
const { RETRYABLE } = require("./lib/status");

config.rife = resolveRifePaths(config.root);

function parseArgs(argv) {
  const args = {
    command: argv[2] || "help",
    limit: null,
    batchSize: null,
    dryRun: false,
    resume: true,
    search: false,
    part: null,
    dir: null,
    statuses: null,
    convert: true,
    fromPart: null,
    yes: false,
    noPg: false,
    keepData: false,
  };

  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") args.dryRun = true;
    else if (a === "--yes") args.yes = true;
    else if (a === "--no-pg") args.noPg = true;
    else if (a === "--keep-data") args.keepData = true;
    else if (a === "--no-resume") args.resume = false;
    else if (a === "--search") args.search = true;
    else if (a === "--no-convert") args.convert = false;
    else if (a === "--limit" && argv[i + 1]) args.limit = Number(argv[++i]);
    else if (a === "--batch-size" && argv[i + 1]) args.batchSize = Number(argv[++i]);
    else if (a === "--part" && argv[i + 1]) args.part = Number(argv[++i]);
    else if (a === "--from-part" && argv[i + 1]) args.fromPart = Number(argv[++i]);
    else if (a === "--dir" && argv[i + 1]) args.dir = argv[++i];
    else if (a === "--status" && argv[i + 1]) {
      args.statuses = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    }
  }
  return args;
}

function printHelp() {
  console.log(`
OpenVid Upload Pipeline (servidor)
=================================

Ingestão (zips Hugging Face):
  ingest         Download + extração + convert + index (use --part N ou --limit 1)
  download       Só baixa zips (--part N ou --limit 1)
  extract        Só extrai zips já baixados (--part N)

Pipeline:
  index, hf, upload, embed, insert
  local        Pastas locais já extraídas (sem download de zips)
  run          Igual local + auto-descobre OpenVid_part*
  server       Download paralelo + pipeline por parte (limpa zip/pasta ao concluir)

Utilitários:
  status       Resumo com GB e contadores
  retry        Reenfileira erros (--status error,missing_file)
  reset        Limpa SQLite + PostgreSQL e reinicia do zip (--from-part 3 --yes)

Opções:
  --dir PATH         Pasta(s) de vídeos (ex: ./OpenVid_part2 ou p1,p2)
  --limit N          Máximo de vídeos ou partes
  --batch-size N     Tamanho do lote
  --part N           Apenas OpenVid_partN (com convert)
  --from-part N      Reset: pula partes 0..N-1, começa em partN
  --yes              Confirma reset destrutivo
  --no-pg            Reset só SQLite (não apaga PostgreSQL)
  --keep-data        Reset só BD (mantém zips/pastas em data/)
  --no-convert       Pula conversão mp4a no modo local
  --status a,b,c     Status para retry (padrão: ${RETRYABLE.join(",")})
  --dry-run          Simula
  --no-resume        Reprocessa parciais
  --search           HF via API

Variáveis:
  VIDEOS_DIRS=./OpenVid_part2   Alternativa permanente ao --dir
  LOG_FORMAT=json
  LOG_LEVEL=strategic   # strategic = resumo para liderança | debug = tudo
  PG_SSL_REJECT_UNAUTHORIZED=false
  PG_INSERT_DELAY_MS=100
  PG_INSERT_SUB_BATCH_SIZE=10

Exemplos:
  node pipeline.js reset --from-part 3 --yes
  node pipeline.js server
  node pipeline.js download --part 100
  node pipeline.js download --limit 1
  node pipeline.js extract --part 100
  node pipeline.js local --dir ./OpenVid_part1,./OpenVid_part2 --batch-size 50
  node pipeline.js local --limit 100
  node pipeline.js retry --status error,missing_file --limit 500
`);
}

async function main() {
  const args = parseArgs(process.argv);

  if (args.command === "help" || args.command === "--help") {
    printHelp();
    return;
  }

  if (args.command === "reset") {
    const db = openDb();
    try {
      await cmdReset(db, args);
    } finally {
      db.close();
      await closePgPool();
    }
    return;
  }

  const { needsTools } = validateConfig(args.command);
  if (needsTools) {
    const needsDownload = ["ingest", "download", "server"].includes(args.command);
    await assertTools({
      needsFfmpeg: ["convert", "upload", "run", "local", "server", "retry"].includes(args.command),
      needsWget: needsDownload && config.ingest.useWget,
      needsUnzip: args.command === "ingest" || args.command === "extract" || args.command === "server",
    });
  }

  const db = openDb();

  try {
    switch (args.command) {
      case "ingest":
        if (args.part != null) await processZipPart(db, args.part);
        else await cmdIngest(db, args);
        printStatusReport(db);
        break;
      case "download":
        await cmdDownload(db, args);
        printStatusReport(db);
        break;
      case "extract":
        await cmdExtract(db, args);
        printStatusReport(db);
        break;
      case "convert":
        await cmdConvert(args);
        break;
      case "index":
        await cmdIndex(db, args);
        break;
      case "hf":
        await cmdHf(db, args);
        break;
      case "upload":
        await cmdUpload(db, args);
        break;
      case "embed":
        await cmdEmbed(db, args);
        break;
      case "insert":
        await cmdInsert(db, args);
        break;
      case "run":
        await cmdRun(db, args);
        break;
      case "local":
        await cmdLocal(db, args);
        break;
      case "server":
        await cmdServer(db, args);
        break;
      case "retry":
        await cmdRetry(db, args);
        printStatusReport(db);
        break;
      case "status":
        printStatusReport(db);
        break;
      default:
        printHelp();
        process.exitCode = 1;
    }
  } finally {
    db.close();
    await closePgPool();
  }
}

main().catch((err) => {
  console.error("Erro fatal:", err);
  process.exit(1);
});
