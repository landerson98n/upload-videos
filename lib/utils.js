"use strict";

const { spawn, execFile } = require("child_process");
const { promisify } = require("util");
const { log: loggerLog, logDebug: loggerDebug } = require("./logger");

const execFileAsync = promisify(execFile);

const MAX_RETRIES = 4;

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function formatGb(bytes) {
  return `${((Number(bytes) || 0) / 1024 ** 3).toFixed(2)} GB`;
}

function log(msg, data) {
  loggerLog(msg, data);
}

function logDebug(msg, data) {
  loggerDebug(msg, data);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function withRetry(fn, label, options = {}) {
  const maxAttempts = options.maxAttempts || MAX_RETRIES;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = String(err.message || err);
      const isRateOrUpstream = /HTTP 429|HTTP 503|ECONNRESET|EPIPE|fetch failed/i.test(msg);
      const wait = isRateOrUpstream
        ? Math.min(5000 * 2 ** (attempt - 1), 60000)
        : Math.min(1000 * 2 ** (attempt - 1), 15000);
      logDebug(`${label} falhou (tentativa ${attempt}/${maxAttempts}): ${msg.slice(0, 200)}. Retry em ${wait}ms`);
      await sleep(wait);
    }
  }
  throw lastErr;
}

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

async function commandExists(name) {
  try {
    await execFileAsync("which", [name]);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  MAX_RETRIES,
  formatBytes,
  formatGb,
  log,
  logDebug,
  sleep,
  withRetry,
  run,
  commandExists,
};
