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
const ttlInt = function(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) throw new Error(name + ' must be a positive integer, got: ' + raw);
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(name + ' must be a positive integer, got: ' + raw);
  return n;
};
const bool = function(v, d) { return v == null ? d : ['1','true','yes','on'].includes(String(v).toLowerCase()); };
const config = {
  port: int(process.env.PORT, 8080),
  host: process.env.HOST || '0.0.0.0',
  baseDomain: (process.env.BASE_DOMAIN || 'p.meldrixai.xyz').toLowerCase().replace(/^\*\./, '').replace(/\.$/, ''),
  defaultTtlSeconds: ttlInt('DEFAULT_TTL_SECONDS', 300),
  maxTtlSeconds: ttlInt('MAX_TTL_SECONDS', 3600),
  minTtlSeconds: ttlInt('MIN_TTL_SECONDS', 5),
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
  bridgeMaxBodyBytes: int(process.env.BRIDGE_MAX_BODY_BYTES, 10485760)
};
if (config.minTtlSeconds > config.maxTtlSeconds) {
  throw new Error('MIN_TTL_SECONDS (' + config.minTtlSeconds + ') must be <= MAX_TTL_SECONDS (' + config.maxTtlSeconds + ')');
}
if (config.defaultTtlSeconds < config.minTtlSeconds || config.defaultTtlSeconds > config.maxTtlSeconds) {
  throw new Error('DEFAULT_TTL_SECONDS (' + config.defaultTtlSeconds + ') must be between MIN_TTL_SECONDS (' + config.minTtlSeconds + ') and MAX_TTL_SECONDS (' + config.maxTtlSeconds + ')');
}
module.exports = config;
