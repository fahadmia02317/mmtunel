'use strict';

/**
 * Adapters are required lazily. In postgres mode better-sqlite3 must never be
 * loaded: its native addon can crash (SIGSEGV) inside restricted container
 * sandboxes such as Vercel's runtime, even when it is not used.
 */
async function createAdapter(config) {
  if (config.storageBackend === 'postgres') {
    const PostgresAdapter = require('./postgres');
    return new PostgresAdapter(config.databaseUrl).init();
  }
  const SqliteAdapter = require('./sqlite');
  return new SqliteAdapter(config.sqlitePath).init();
}

module.exports = { createAdapter };
