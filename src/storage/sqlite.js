'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('./schema');

class SqliteAdapter {
  constructor(filePath) {
    this.filePath = filePath;
    this.db = null;
  }
  async init() {
    const dir = path.dirname(this.filePath);
    if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true });
    this.db = new Database(this.filePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');
    this.db.exec(schema.SQLITE_SCHEMA);
    return this;
  }
  async insert(record) {
    const cols = schema.FIELDS.join(', ');
    const marks = schema.FIELDS.map(function(){ return '?'; }).join(', ');
    this.db.prepare('INSERT INTO previews (' + cols + ') VALUES (' + marks + ')').run(schema.fromRecord(record));
    return record;
  }
  async get(subdomain, includeExpired) {
    let sql = 'SELECT * FROM previews WHERE subdomain = ?';
    if (!includeExpired) sql += " AND status = 'active'";
    const row = this.db.prepare(sql).get(subdomain);
    return schema.toRecord(row);
  }
  async delete(subdomain) {
    return this.db.prepare('DELETE FROM previews WHERE subdomain = ?').run(subdomain).changes > 0;
  }
  async markExpired(subdomain) {
    return this.db.prepare("UPDATE previews SET status = 'expired' WHERE subdomain = ? AND status = 'active'").run(subdomain).changes > 0;
  }
  async markManyExpired(subdomains) {
    if (!subdomains.length) return 0;
    const stmt = this.db.prepare("UPDATE previews SET status = 'expired' WHERE subdomain = ? AND status = 'active'");
    let n = 0;
    for (const sub of subdomains) n += stmt.run(sub).changes;
    return n;
  }
  async listActive() {
    return this.db.prepare("SELECT * FROM previews WHERE status = 'active'").all().map(schema.toRecord);
  }
  async countActive() {
    return this.db.prepare("SELECT COUNT(*) AS n FROM previews WHERE status = 'active'").get().n;
  }
  async countActiveByOwner(ownerKeyId) {
    return this.db.prepare("SELECT COUNT(*) AS n FROM previews WHERE owner_key_id = ? AND status = 'active'").get(ownerKeyId).n;
  }
  async listActiveByOwner(ownerKeyId) {
    return this.db.prepare("SELECT * FROM previews WHERE owner_key_id = ? AND status = 'active'").all(ownerKeyId).map(schema.toRecord);
  }
  async subdomainExists(subdomain) {
    return Boolean(this.db.prepare('SELECT 1 FROM previews WHERE subdomain = ?').get(subdomain));
  }
  async deleteOldTombstones(cutoffMs) {
    return this.db.prepare("DELETE FROM previews WHERE status != 'active' AND created_at_ms < ?").run(cutoffMs).changes;
  }
  async close() { if (this.db) { this.db.close(); this.db = null; } }
}
module.exports = SqliteAdapter;
