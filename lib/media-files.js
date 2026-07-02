"use strict";

const fsp = require("fs/promises");
const path = require("path");

function matchesExtension(name, extensions) {
  const lower = name.toLowerCase();
  return extensions.some((ext) => {
    const normalized = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
    return lower.endsWith(normalized);
  });
}

/**
 * Percorre rootDir recursivamente e retorna arquivos de mídia.
 * @returns {Promise<Array<{ filename: string, localPath: string, relativePath: string }>>}
 */
async function collectMediaFiles(rootDir, options = {}) {
  const { extensions = [".mp4", ".mp4a"], skipDir } = options;
  const files = [];

  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const localPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDir && skipDir(localPath, entry.name)) continue;
        await walk(localPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!matchesExtension(entry.name, extensions)) continue;

      files.push({
        filename: entry.name,
        localPath,
        relativePath: path.relative(rootDir, localPath),
      });
    }
  }

  await walk(rootDir);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return files;
}

async function countMediaFiles(rootDir, extensions) {
  const files = await collectMediaFiles(rootDir, { extensions });
  return files.length;
}

module.exports = {
  collectMediaFiles,
  countMediaFiles,
  matchesExtension,
};
