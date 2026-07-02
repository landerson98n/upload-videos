"use strict";

const { Pool } = require("pg");

let pool = null;
let poolKey = null;

function getPgPool(config) {
  const key = `${config.databaseUrl}|${JSON.stringify(config.pg.ssl)}|${config.pg.poolMax}`;
  if (pool && poolKey !== key) {
    pool.end().catch(() => {});
    pool = null;
  }

  if (!pool) {
    const ssl = config.pg.ssl === false ? false : config.pg.ssl || { rejectUnauthorized: false };
    pool = new Pool({
      connectionString: config.databaseUrl,
      ssl,
      max: config.pg.poolMax,
      connectionTimeoutMillis: config.pg.connectionTimeoutMs,
      idleTimeoutMillis: config.pg.idleTimeoutMs,
      application_name: config.pg.applicationName,
    });
    poolKey = key;
  }
  return pool;
}

async function closePgPool() {
  if (pool) {
    await pool.end();
    pool = null;
    poolKey = null;
  }
}

module.exports = { getPgPool, closePgPool };
