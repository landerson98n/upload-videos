"use strict";

/** Estados do pipeline — use sempre estas constantes em queries e updates. */
const Status = Object.freeze({
  PENDING: "pending",
  DURATION_FILTERED: "duration_filtered",
  HF_FOUND: "hf_found",
  UPLOADED: "uploaded",
  EMBEDDED: "embedded",
  DONE: "done",
  ERROR: "error",
  HF_NOT_FOUND: "hf_not_found",
  MISSING_FILE: "missing_file",
  CODEC_FILTERED: "codec_filtered",
  AUDIO_ONLY: "audio_only",
});

const HF_QUEUE = [Status.PENDING, Status.DURATION_FILTERED];

const PIPELINE_ACTIVE = [
  ...HF_QUEUE,
  Status.HF_FOUND,
  Status.UPLOADED,
  Status.EMBEDDED,
];

const RETRYABLE = [
  Status.ERROR,
  Status.MISSING_FILE,
  Status.HF_NOT_FOUND,
  Status.CODEC_FILTERED,
];

function sqlIn(statuses) {
  return statuses.map((s) => `'${s}'`).join(", ");
}

module.exports = { Status, HF_QUEUE, PIPELINE_ACTIVE, RETRYABLE, sqlIn };
