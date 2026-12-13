'use strict';
const crypto = require('crypto');
const config = require('./config');

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function randomSlug() {
  let out = '';
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return 'pv-' + out;
}

class PreviewStore {
  constructor() { this.map = new Map(); }
  generateSubdomain() {
    for (let attempt = 0; attempt < 10; attempt++) {
      const sub = randomSlug();
      if (!this.map.has(sub)) return sub;
    }
    throw new Error('could not generate a unique subdomain');
  }
  create(entry) { this.map.set(entry.subdomain, entry); return entry; }
  get(subdomain) {
    const e = this.map.get(subdomain);
    if (!e) return null;
    if (Date.now() >= e.expiresAtMs) { this.map.delete(subdomain); return null; }
    return e;
  }
  getIncludingExpired(subdomain) { return this.map.get(subdomain) || null; }
  delete(subdomain) { return this.map.delete(subdomain); }
  sweepExpired() {
    const now = Date.now();
    let removed = 0;
    for (const pair of this.map.entries()) {
      if (now >= pair[1].expiresAtMs) { this.map.delete(pair[0]); removed++; }
    }
    return removed;
  }
  countByApiKeyId(apiKeyId) {
    this.sweepExpired();
    let n = 0;
    for (const e of this.map.values()) if (e.apiKeyId === apiKeyId) n++;
    return n;
  }
  listByApiKeyId(apiKeyId) {
    this.sweepExpired();
    const out = [];
    for (const e of this.map.values()) if (e.apiKeyId === apiKeyId) out.push(e);
    return out;
  }
  get size() { this.sweepExpired(); return this.map.size; }
}

function toPublic(entry) {
  const out = {
    preview_url: 'https://' + entry.subdomain + '.' + config.baseDomain,
    subdomain: entry.subdomain,
    target_url: entry.targetUrl,
    mode: entry.mode || 'public',
    expires_at: new Date(entry.expiresAtMs).toISOString(),
    ttl_seconds: entry.ttlSeconds,
    created_at: new Date(entry.createdAtMs).toISOString()
  };
  if (entry.mode === 'localhost') {
    out.local_port = entry.localPort;
    out.bridge_online = Boolean(entry.lastBridgeSeenMs && (Date.now() - entry.lastBridgeSeenMs) < config.bridgeOfflineAfterMs);
  }
  return out;
}

module.exports = { PreviewStore: PreviewStore, toPublic: toPublic, randomSlug: randomSlug };
