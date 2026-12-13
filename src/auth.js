'use strict';
const crypto = require('crypto');
const config = require('./config');
const httpError = require('./validate').httpError;

function hashKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 32);
}
function extractApiKey(req) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const h = req.headers['x-api-key'] || req.headers['x-meldrix-api-key'] || '';
  return String(h).trim();
}

const validateCache = new Map();
async function validateViaRemote(key) {
  const cacheKey = hashKey(key);
  const hit = validateCache.get(cacheKey);
  if (hit && hit.expiresAtMs > Date.now()) return true;
  const ctrl = new AbortController();
  const timer = setTimeout(function(){ ctrl.abort(); }, config.apiKeyValidateTimeoutMs);
  try {
    const res = await fetch(config.apiKeyValidateUrl, {
      method: 'GET',
      headers: { authorization: 'Bearer ' + key, 'x-api-key': key, accept: 'application/json' },
      signal: ctrl.signal
    });
    if (!res.ok) return false;
    let valid = true;
    try {
      const body = await res.json();
      if (body && typeof body.valid === 'boolean') valid = body.valid;
      if (body && body.ok === false) valid = false;
    } catch (e) { valid = true; }
    if (valid) validateCache.set(cacheKey, { expiresAtMs: Date.now() + 60000 });
    return valid;
  } catch (e) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function authenticate(req) {
  const key = extractApiKey(req);
  if (!key) {
    if (config.allowUnauthenticatedDev) return { apiKeyId: 'dev-anon', keyHash: 'dev-anon' };
    throw httpError(401, 'missing API key: send Authorization: Bearer <API_KEY> or X-API-Key');
  }
  const keyHash = hashKey(key);
  if (config.apiKeyValidateUrl) {
    const ok = await validateViaRemote(key);
    if (!ok) throw httpError(401, 'invalid API key');
    return { apiKeyId: keyHash, keyHash: keyHash };
  }
  if (config.apiKeys.size > 0) {
    if (!config.apiKeys.has(key)) throw httpError(401, 'invalid API key');
    return { apiKeyId: keyHash, keyHash: keyHash };
  }
  if (config.allowUnauthenticatedDev) return { apiKeyId: keyHash, keyHash: keyHash };
  throw httpError(500, 'server misconfigured: set API_KEYS or API_KEY_VALIDATE_URL');
}

const rateWindows = new Map();
function checkRateLimit(apiKeyId) {
  const limit = config.rateLimitPerMinute;
  if (!limit || limit <= 0) return;
  const now = Date.now();
  const windowStart = now - 60000;
  let arr = rateWindows.get(apiKeyId) || [];
  arr = arr.filter(function(t){ return t > windowStart; });
  if (arr.length >= limit) {
    rateWindows.set(apiKeyId, arr);
    const e = httpError(429, 'rate limit exceeded: max ' + limit + ' preview creations per minute per API key');
    e.retryAfterSeconds = Math.ceil((arr[0] + 60000 - now) / 1000);
    throw e;
  }
  arr.push(now);
  rateWindows.set(apiKeyId, arr);
  if (rateWindows.size > 10000) {
    for (const pair of rateWindows.entries()) {
      const kept = pair[1].filter(function(t){ return t > windowStart; });
      if (!kept.length) rateWindows.delete(pair[0]);
    }
  }
}

module.exports = { authenticate: authenticate, extractApiKey: extractApiKey, hashKey: hashKey, checkRateLimit: checkRateLimit };
