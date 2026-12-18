'use strict';
const SqliteAdapter = require('./sqlite');
const PostgresAdapter = require('./postgres');

async function createAdapter(config) {
  if (config.storageBackend === 'postgres') return new PostgresAdapter(config.databaseUrl).init();
  return new SqliteAdapter(config.sqlitePath).init();
}

module.exports = { createAdapter, SqliteAdapter, PostgresAdapter };
