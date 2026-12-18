'use strict';
const net = require('net');
const dns = require('dns').promises;
const config = require('./config');

function httpError(status, message) {
  const e = new Error(message);
  e.statusCode = status;
  return e;
}

function isPrivateIPv4(ip) {
  const p = ip.split('.').map(function(n){ return parseInt(n, 10); });
  if (p.length !== 4 || p.some(function(n){ return !Number.isFinite(n); })) return true;
  if (p[0] === 10) return true;
  if (p[0] === 127) return true;
  if (p[0] === 0) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
  if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
  if (p[0] >= 224) return true;
  return false;
}

function isPrivateIp(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return isPrivateIPv4(ip);
  if (kind === 6) {
    const low = ip.toLowerCase();
    if (low === '::1' || low === '::') return true;
    if (low.startsWith('fc') || low.startsWith('fd')) return true;
    if (low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb')) return true;
    const mapped = low.match(/ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIPv4(mapped[1]);
    return false;
  }
  return true;
}

const BLOCKED_NAMES = new Set(['localhost', 'metadata.google.internal', 'metadata', 'instance-data']);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.home', '.corp'];

async function resolveAndCheck(hostname) {
  if (config.allowPrivateTargets) return [];
  const kind = net.isIP(hostname);
  if (kind) {
    if (isPrivateIp(hostname)) throw httpError(400, 'target_url resolves to a private or reserved address');
    return [hostname];
  }
  let records;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw httpError(400, 'target_url hostname could not be resolved: ' + err.code);
  }
  const ips = records.map(function(r){ return r.address; });
  for (const ip of ips) {
    if (isPrivateIp(ip)) throw httpError(400, 'target_url resolves to a private or reserved address');
  }
  return ips;
}

async function validateTargetUrl(raw) {
  if (!raw || typeof raw !== 'string') throw httpError(400, 'target_url is required');
  let urlObj;
  try { urlObj = new URL(raw); } catch (e) { throw httpError(400, 'target_url is not a valid URL'); }
  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') throw httpError(400, 'target_url must use http or https');
  if (urlObj.username || urlObj.password) throw httpError(400, 'target_url must not contain credentials');
  const hostname = urlObj.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) throw httpError(400, 'target_url must contain a hostname');
  if (BLOCKED_NAMES.has(hostname)) throw httpError(400, 'target_url host is blocked');
  for (const suf of BLOCKED_SUFFIXES) {
    if (hostname.endsWith(suf)) throw httpError(400, 'target_url host is blocked');
  }
  if (hostname === config.baseDomain || hostname.endsWith('.' + config.baseDomain)) {
    throw httpError(400, 'target_url must not point back to the preview domain');
  }
  if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') {
    throw httpError(400, 'target_url host is blocked');
  }
  const ips = await resolveAndCheck(hostname);
  return { urlObj: urlObj, hostname: hostname, ips: ips };
}

async function recheckTarget(preview) {
  if (config.allowPrivateTargets) return;
  await resolveAndCheck(preview.hostname);
}

/**
 * Resolve and validate a hostname, then return one validated IP to connect to.
 * Connecting to the validated address (instead of letting Node resolve again)
 * closes the DNS-rebinding TOCTOU gap. Returns null only when private-target
 * testing is explicitly enabled.
 */
async function resolveForConnection(hostname) {
  if (config.allowPrivateTargets) return null;
  const ips = await resolveAndCheck(hostname);
  if (!ips.length) throw httpError(400, 'target hostname could not be resolved');
  return ips[0];
}

module.exports = { validateTargetUrl: validateTargetUrl, recheckTarget: recheckTarget, resolveForConnection: resolveForConnection, isPrivateIp: isPrivateIp, httpError: httpError };
