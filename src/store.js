'use strict';
const crypto = require('crypto');
const config = require('./config');
const bridge = require('./bridge');

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function randomSlug() {
  let out = '';
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return 'pv-' + out;
}

/**
 * Persistent preview store. The adapter is the source of truth for preview
 * records; `runtime` holds only process-local bridge state (queues, waiters,
 * timers) which must never be persisted.
 */
class PreviewStore {
  constructor() {
    this.adapter = null;
    this.runtime = new Map();
  }

  async init(adapter) {
    this.adapter = adapter;
    const records = await this.adapter.listActive();
    const now = Date.now();
    for (const record of records) {
      if (record.expiresAtMs !== null && now >= record.expiresAtMs) {
        await this.adapter.markExpired(record.subdomain);
        record.status = 'expired';
      }
      this.hydrate(record);
    }
    return this;
  }

  hydrate(record) {
    let entry = this.runtime.get(record.subdomain);
    if (!entry) {
      entry = bridge.initEntry({});
      this.runtime.set(record.subdomain, entry);
    }
    entry.id = record.id;
    entry.subdomain = record.subdomain;
    entry.targetUrl = record.targetUrl;
    entry.targetUrlObj = new URL(record.targetUrl);
    entry.domainId = record.domainId;
    entry.createdAtMs = record.createdAtMs;
    entry.expiresAtMs = record.expiresAtMs;
    entry.ttlSeconds = record.ttlSeconds;
    entry.apiKeyId = record.apiKeyId;
    entry.mode = record.mode;
    entry.status = record.status;
    entry.localPort = record.localPort;
    entry.localHost = record.localHost;
    entry.bridgeTokenHash = record.bridgeTokenHash;
    return entry;
  }

  async generateSubdomain() {
    for (let attempt = 0; attempt < 10; attempt++) {
      const sub = randomSlug();
      if (!(await this.adapter.subdomainExists(sub))) return sub;
    }
    throw new Error('could not generate a unique subdomain');
  }

  async create(entry) {
    await this.adapter.insert(entry);
    return this.hydrate(entry);
  }

  async get(subdomain) {
    const record = await this.adapter.get(subdomain, false);
    return record ? this.hydrate(record) : null;
  }

  async getIncludingExpired(subdomain) {
    const record = await this.adapter.get(subdomain, true);
    return record ? this.hydrate(record) : null;
  }

  async delete(subdomain) {
    const ok = await this.adapter.delete(subdomain);
    this.runtime.delete(subdomain);
    return ok;
  }

  async markExpired(subdomain) {
    const ok = await this.adapter.markExpired(subdomain);
    const entry = this.runtime.get(subdomain);
    if (entry) {
      entry.status = 'expired';
      bridge.failPending(entry, 'Preview expired');
    }
    return ok;
  }

  async sweepExpired() {
    const now = Date.now();
    const active = await this.adapter.listActive();
    const expired = active.filter(function(e){ return e.expiresAtMs !== null && now >= e.expiresAtMs; });
    if (expired.length) {
      await this.adapter.markManyExpired(expired.map(function(e){ return e.subdomain; }));
      for (const record of expired) {
        const entry = this.runtime.get(record.subdomain);
        if (entry) { entry.status = 'expired'; bridge.failPending(entry, 'Preview expired'); }
      }
    }
    await this.adapter.deleteOldTombstones(now - config.expiredRetentionMs);
    return expired.length;
  }

  async countActive() { return this.adapter.countActive(); }
  async countActiveByOwner(apiKeyId) { return this.adapter.countActiveByOwner(apiKeyId); }
  async listActiveByOwner(apiKeyId) {
    const records = await this.adapter.listActiveByOwner(apiKeyId);
    return records.map((r) => this.hydrate(r));
  }
  async close() { if (this.adapter) await this.adapter.close(); }
}

function toPublic(entry) {
  const out = {
    preview_url: 'https://' + entry.subdomain + '.' + config.baseDomain,
    subdomain: entry.subdomain,
    target_url: entry.targetUrl,
    mode: entry.mode || 'public',
    expires_at: entry.expiresAtMs === null ? null : new Date(entry.expiresAtMs).toISOString(),
    ttl_seconds: entry.ttlSeconds,
    created_at: new Date(entry.createdAtMs).toISOString()
  };
  if (entry.mode === 'localhost') {
    out.local_port = entry.localPort;
    out.bridge_online = Boolean(entry.lastBridgeSeenMs && (Date.now() - entry.lastBridgeSeenMs) < config.bridgeOfflineAfterMs);
  }
  return out;
}

module.exports = { PreviewStore, toPublic, randomSlug };
