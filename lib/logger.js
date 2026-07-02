"use strict";

const LOG_FORMAT = process.env.LOG_FORMAT || "text";
const LOG_LEVEL = process.env.LOG_LEVEL || "strategic";

function isDebugLog() {
  return LOG_LEVEL === "debug";
}

function emit(level, msg, data) {
  const ts = new Date().toISOString();

  if (LOG_FORMAT === "json") {
    const entry = { ts, level, msg };
    if (data !== undefined) {
      if (typeof data === "object" && data !== null && !Array.isArray(data)) {
        Object.assign(entry, data);
      } else {
        entry.data = data;
      }
    }
    console.log(JSON.stringify(entry));
    return;
  }

  if (data !== undefined) console.log(`[${ts}] ${msg}`, data);
  else console.log(`[${ts}] ${msg}`);
}

/** Logs estratégicos — sempre visíveis (padrão para líder/ops). */
function log(msg, data) {
  emit("info", msg, data);
}

/** Detalhe operacional — só com LOG_LEVEL=debug. */
function logDebug(msg, data) {
  if (isDebugLog()) emit("debug", msg, data);
}

function logWarn(msg, data) {
  emit("warn", msg, data);
}

function logEvent(phase, fields = {}) {
  log(fields.msg || phase, { phase, ...fields });
}

module.exports = { log, logDebug, logWarn, logEvent, isDebugLog, LOG_FORMAT, LOG_LEVEL };
