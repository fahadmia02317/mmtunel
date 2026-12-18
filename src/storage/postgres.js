'use strict';
const { Pool } = require('pg');
const schema = require('./schema');

class PostgresAdapter {
  constructor(connectionString) {
    this.connectionString = connectionString;
    this.pool = null;
  }
  async init() {
    this.pool = new Pool({ connectionString: this.connectionString, max: 10 });
    await this.pool.query(schema.POSTGRES_SCHEMA);
    return this;
  }
  async insert(record) {
    const cols = schema.FIELDS.join(', ');
    const marks = schema.FIELDS.map(function(_, i){ return '$' + (i + 1); }).join(', ');
    await this.pool.query('INSERT INTO previews (' + cols + ') VALUES (' + marks + ')', schema.fromRecord(record));
    return record;
  }
  async get(subdomain, includeExpired) {
    let sql = 'SELECT * FROM previews WHERE subdomain = $1';
    if (!includeExpired) sql += " AND status = 'active'";
    const res = await this.pool.query(sql, [subdomain]);
    return schema.toRecord(res.rows[0]);
  }
  async delete(subdomain) {
    const res = await this.pool.query('DELETE FROM previews WHERE subdomain = $1', [subdomain]);
    return res.rowCount > 0;
  }
  async markExpired(subdomain) {
    const res = await this.pool.query("UPDATE previews SET status = 'expired' WHERE subdomain = $1 AND status = 'active'", [subdomain]);
    return res.rowCount > 0;
  }
  async markManyExpired(subdomains) {
    if (!subdomains.length) return 0;
    const res = await this.pool.query("UPDATE previews SET status = 'expired' WHERE subdomain = ANY($1) AND status = 'active'", [subdomains]);
    return res.rowCount;
  }
  async listActive() {
    const res = await this.pool.query("SELECT * FROM previews WHERE status = 'active'");
    return res.rows.map(schema.toRecord);
  }
  async countActive() {
    const res = await this.pool.query("SELECT COUNT(*)::int AS n FROM previews WHERE status = 'active'");
    return res.rows[0].n;
  }
  async countActiveByOwner(ownerKeyId) {
    const res = await this.pool.query("SELECT COUNT(*)::int AS n FROM previews WHERE owner_key_id = $1 AND status = 'active'", [ownerKeyId]);
    return res.rows[0].n;
  }
  async listActiveByOwner(ownerKeyId) {
    const res = await this.pool.query("SELECT * FROM previews WHERE owner_key_id = $1 AND status = 'active'", [ownerKeyId]);
    return res.rows.map(schema.toRecord);
  }
  async subdomainExists(subdomain) {
    const res = await this.pool.query('SELECT 1 FROM previews WHERE subdomain = $1', [subdomain]);
    return res.rowCount > 0;
  }
  async deleteOldTombstones(cutoffMs) {
    const res = await this.pool.query("DELETE FROM previews WHERE status != 'active' AND created_at_ms < $1", [cutoffMs]);
    return res.rowCount;
  }
  async close() { if (this.pool) { await this.pool.end(); this.pool = null; } }
}
module.exports = PostgresAdapter;
