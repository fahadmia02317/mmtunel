'use strict';

const SCHEMA_VERSION = '1';

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS previews (
  id TEXT PRIMARY KEY,
  subdomain TEXT NOT NULL UNIQUE,
  target_url TEXT NOT NULL,
  domain_id TEXT,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER,
  ttl_seconds INTEGER NOT NULL,
  owner_key_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  local_port INTEGER,
  local_host TEXT,
  bridge_token_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_previews_owner ON previews(owner_key_id, status);
CREATE INDEX IF NOT EXISTS idx_previews_expiry ON previews(status, expires_at_ms);
CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO schema_meta(key, value) VALUES ('schema_version', '1');
`;

const POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS previews (
  id TEXT PRIMARY KEY,
  subdomain TEXT NOT NULL UNIQUE,
  target_url TEXT NOT NULL,
  domain_id TEXT,
  created_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT,
  ttl_seconds INTEGER NOT NULL,
  owner_key_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  local_port INTEGER,
  local_host TEXT,
  bridge_token_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_previews_owner ON previews(owner_key_id, status);
CREATE INDEX IF NOT EXISTS idx_previews_expiry ON previews(status, expires_at_ms);
CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO schema_meta(key, value) VALUES ('schema_version', '1') ON CONFLICT (key) DO NOTHING;
`;

const FIELDS = [
  'id', 'subdomain', 'target_url', 'domain_id', 'created_at_ms', 'expires_at_ms',
  'ttl_seconds', 'owner_key_id', 'mode', 'status', 'local_port', 'local_host', 'bridge_token_hash'
];

function toRecord(row) {
  if (!row) return null;
  return {
    id: row.id,
    subdomain: row.subdomain,
    targetUrl: row.target_url,
    domainId: row.domain_id || null,
    createdAtMs: Number(row.created_at_ms),
    expiresAtMs: row.expires_at_ms === null || row.expires_at_ms === undefined ? null : Number(row.expires_at_ms),
    ttlSeconds: Number(row.ttl_seconds),
    apiKeyId: row.owner_key_id,
    mode: row.mode,
    status: row.status,
    localPort: row.local_port === null || row.local_port === undefined ? null : Number(row.local_port),
    localHost: row.local_host || null,
    bridgeTokenHash: row.bridge_token_hash || null
  };
}

function fromRecord(record) {
  return [
    record.id, record.subdomain, record.targetUrl, record.domainId || null,
    record.createdAtMs, record.expiresAtMs, record.ttlSeconds, record.apiKeyId,
    record.mode, record.status, record.localPort, record.localHost, record.bridgeTokenHash || null
  ];
}

module.exports = { SCHEMA_VERSION, SQLITE_SCHEMA, POSTGRES_SCHEMA, FIELDS, toRecord, fromRecord };
