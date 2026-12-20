'use strict';
const fs = require('fs');
const path = require('path');
(function loadDotEnv() {
  const p = path.join(process.cwd(), '.env');
  if (!fs.existsSync(p)) return;
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 1) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v;
  }
})();
const int = function(v, d) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
// TTL values must be explicit positive integers. A malformed value must fail
// loudly instead of silently producing a preview with an unintended lifetime.
// allowZero=true means 0 is a valid value and represents "unlimited".
const ttlInt = function(name, fallback, allowZero) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) throw new Error(name + ' must be a non-negative integer, got: ' + raw);
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 0 || (n === 0 && !allowZero)) {
    throw new Error(name + ' must be ' + (allowZero ? 'a non-negative integer' : 'a positive integer') + ', got: ' + raw);
  }
  return n;
};
const bool = function(v, d) { return v == null ? d : ['1','true','yes','on'].includes(String(v).toLowerCase()); };
const config = {
  port: int(process.env.PORT, 8080),
  host: process.env.HOST || '0.0.0.0',
  baseDomain: (process.env.BASE_DOMAIN || 'p.localhost').toLowerCase().replace(/^\*\./, '').replace(/\.$/, ''),
  defaultTtlSeconds: ttlInt('DEFAULT_TTL_SECONDS', 300, true),
  maxTtlSeconds: ttlInt('MAX_TTL_SECONDS', 3600, true),
  minTtlSeconds: ttlInt('MIN_TTL_SECONDS', 5, false),
  apiKeys: new Set((process.env.API_KEYS || '').split(',').map(function(s){ return s.trim(); }).filter(Boolean)),
  apiKeyValidateUrl: process.env.API_KEY_VALIDATE_URL || '',
  apiKeyValidateTimeoutMs: int(process.env.API_KEY_VALIDATE_TIMEOUT_MS, 3000),
  allowUnauthenticatedDev: bool(process.env.ALLOW_UNAUTHENTICATED_DEV, false),
  rateLimitPerMinute: int(process.env.RATE_LIMIT_PER_MINUTE, 30),
  maxConcurrentPerKey: int(process.env.MAX_CONCURRENT_PER_KEY, 5),
  maxTotalPreviews: int(process.env.MAX_TOTAL_PREVIEWS, 1000),
  allowPrivateTargets: bool(process.env.ALLOW_PRIVATE_TARGETS, false),
  trustProxy: bool(process.env.TRUST_PROXY, false),
  cleanupIntervalMs: int(process.env.CLEANUP_INTERVAL_MS, 5000),
  bridgeOfflineAfterMs: int(process.env.BRIDGE_OFFLINE_AFTER_MS, 5000),
  bridgePollTimeoutMs: int(process.env.BRIDGE_POLL_TIMEOUT_MS, 25000),
  bridgeRequestTimeoutMs: int(process.env.BRIDGE_REQUEST_TIMEOUT_MS, 30000),
  bridgeMaxBodyBytes: int(process.env.BRIDGE_MAX_BODY_BYTES, 10485760),
  // Streaming (SSE) bridge responses use an idle timeout, reset on every
  // chunk, instead of bridgeRequestTimeoutMs: a model reply may legitimately
  // run for minutes as long as tokens keep arriving.
  bridgeStreamIdleTimeoutMs: int(process.env.BRIDGE_STREAM_IDLE_TIMEOUT_MS, 120000),
  storageBackend: String(process.env.STORAGE_BACKEND || 'sqlite').toLowerCase(),
  sqlitePath: process.env.SQLITE_PATH || path.join(process.cwd(), 'data', 'previews.sqlite'),
  databaseUrl: process.env.DATABASE_URL || '',
  expiredRetentionMs: int(process.env.EXPIRED_RETENTION_MS, 86400000)
};
config.unlimitedTtl = config.maxTtlSeconds === 0;
if (!['sqlite', 'postgres'].includes(config.storageBackend)) {
  throw new Error('STORAGE_BACKEND must be sqlite or postgres, got: ' + config.storageBackend);
}
if (config.storageBackend === 'postgres' && !config.databaseUrl) {
  throw new Error('DATABASE_URL is required when STORAGE_BACKEND=postgres');
}
if (config.maxTtlSeconds !== 0 && config.minTtlSeconds > config.maxTtlSeconds) {
  throw new Error('MIN_TTL_SECONDS (' + config.minTtlSeconds + ') must be <= MAX_TTL_SECONDS (' + config.maxTtlSeconds + ')');
}
if (config.defaultTtlSeconds === 0 && config.maxTtlSeconds !== 0) {
  throw new Error('DEFAULT_TTL_SECONDS=0 (unlimited) requires MAX_TTL_SECONDS=0');
}
if (config.defaultTtlSeconds > 0 && config.defaultTtlSeconds < config.minTtlSeconds) {
  throw new Error('DEFAULT_TTL_SECONDS (' + config.defaultTtlSeconds + ') must be at least MIN_TTL_SECONDS (' + config.minTtlSeconds + ')');
}
if (config.defaultTtlSeconds > 0 && config.maxTtlSeconds !== 0 && config.defaultTtlSeconds > config.maxTtlSeconds) {
  throw new Error('DEFAULT_TTL_SECONDS (' + config.defaultTtlSeconds + ') must be at most MAX_TTL_SECONDS (' + config.maxTtlSeconds + ')');
}
module.exports = config;
