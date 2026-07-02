"use strict";

const { spawn, execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: options.quiet ? "ignore" : options.inheritStdio ? "inherit" : "pipe",
      cwd: options.cwd,
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} saiu com código ${code}`));
    });
  });
}

async function ffprobeValue(filePath, args) {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", ...args, "-of", "csv=p=0", filePath],
    { encoding: "utf8" }
  );
  return stdout.trim();
}

async function probeStreams(filePath) {
  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name",
      "-of",
      "json",
      filePath,
    ],
    { encoding: "utf8", maxBuffer: 1024 * 1024 }
  );

  const data = JSON.parse(stdout);
  const streams = data.streams || [];
  return {
    video: streams.find((s) => s.codec_type === "video"),
    audio: streams.find((s) => s.codec_type === "audio"),
    streams,
  };
}

async function probeDuration(filePath) {
  const raw = await ffprobeValue(filePath, ["-show_entries", "format=duration"]);
  const duration = Number(raw);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Duração inválida em ${filePath}: ${raw}`);
  }
  return duration;
}

async function probeFrameInfo(filePath) {
  const nbRaw = await ffprobeValue(filePath, [
    "-select_streams",
    "v:0",
    "-count_frames",
    "-show_entries",
    "stream=nb_read_frames",
  ]);
  const fps = await ffprobeValue(filePath, [
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=r_frame_rate",
  ]);
  const nb = Number(nbRaw);
  if (!Number.isFinite(nb) || nb <= 0) {
    throw new Error(`Contagem de frames inválida em ${filePath}: ${nbRaw}`);
  }
  return { nb, fps };
}

module.exports = {
  run,
  ffprobeValue,
  probeStreams,
  probeDuration,
  probeFrameInfo,
};
