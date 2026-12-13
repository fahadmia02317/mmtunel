'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const storeModule = require('./store');
const PreviewStore = storeModule.PreviewStore;
const toPublic = storeModule.toPublic;
const auth = require('./auth');
const validate = require('./validate');
const proxy = require('./proxy');

const store = new PreviewStore();
const startedAtMs = Date.now();

function sendJson(res, status, obj, extra) {
  const body = JSON.stringify(obj);
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) };
  if (extra) Object.assign(headers, extra);
  res.writeHead(status, headers);
  res.end(body);
}
function sendError(res, err) {
  const status = err.statusCode || 500;
  const payload = { error: err.message || 'internal error' };
  if (err.retryAfterSeconds) payload.retry_after_seconds = err.retryAfterSeconds;
  const extra = {};
  if (err.retryAfterSeconds) extra['retry-after'] = String(err.retryAfterSeconds);
  if (status >= 500) console.error(err);
  sendJson(res, status, payload, extra);
}
function readJsonBody(req) {
  return new Promise(function(resolve, reject) {
    const chunks = [];
    let size = 0;
    req.on('data', function(chunk) {
      size += chunk.length;
      if (size > 65536) { reject(validate.httpError(413, 'request body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', function() {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch (e) { reject(validate.httpError(400, 'invalid JSON body')); }
    });
    req.on('error', reject);
  });
}
function getHost(req) {
  let host = '';
  if (config.trustProxy && req.headers['x-forwarded-host']) host = String(req.headers['x-forwarded-host']).split(',')[0].trim();
  else host = String(req.headers.host || '');
  return host.split(':')[0].toLowerCase().trim();
}
function extractPreviewSubdomain(host) {
  if (!host || host === config.baseDomain) return null;
  const suffix = '.' + config.baseDomain;
  if (host.endsWith(suffix)) return host.slice(0, host.length - suffix.length);
  if (host.endsWith('.localhost')) return host.split('.')[0];
  return null;
}
function lookupPreview(subdomain) {
  const existing = store.getIncludingExpired(subdomain);
  if (!existing) return { state: 'missing' };
  if (Date.now() >= existing.expiresAtMs) {
    store.delete(subdomain);
    return { state: 'expired', entry: existing };
  }
  return { state: 'ok', entry: existing };
}
function landingHtml() {
  try { return fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8'); } catch (e) {}
  return '<!doctype html><html><head><meta charset="utf-8"><title>Meldrix Temp Preview</title></head>' +
    '<body style="font-family:system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;line-height:1.6">' +
    '<h1>Meldrix Temporary Preview</h1>' +
    '<p>Instant 5-minute previews at <code>*.p.meldrixai.xyz</code>. No CLI, no login, no download.</p>' +
    '<p>Create one with a single API call:</p>' +
    '<pre style="background:#111;color:#eee;padding:16px;overflow:auto">curl -X POST https://p.meldrixai.xyz/api/temp-preview \\\n' +
    '  -H "Authorization: Bearer YOUR_MELDRIX_API_KEY" \\\n' +
    '  -H "Content-Type: application/json" \\\n' +
    '  -d \'{"target_url":"https://example.com"}\'</pre>' +
    '<p>Health: <a href="/health">/health</a></p></body></html>';
}

function serveStaticPage(res, fileName) {
  const filePath = path.join(process.cwd(), 'public', fileName);
  fs.readFile(filePath, function(err, data) {
    if (err) { sendJson(res, 404, { error: 'page not found' }); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' });
    res.end(data);
  });
}

async function handleCreatePreview(req, res) {
  const identity = await auth.authenticate(req);
  auth.checkRateLimit(identity.apiKeyId);
  const body = await readJsonBody(req);
  const targetRaw = body.target_url || body.targetUrl || body.url;
  const checked = await validate.validateTargetUrl(targetRaw);
  let ttl = config.defaultTtlSeconds;
  const ttlRaw = body.ttl_seconds !== undefined ? body.ttl_seconds : body.ttlSeconds;
  if (ttlRaw !== undefined && ttlRaw !== null) {
    const n = parseInt(ttlRaw, 10);
    if (!Number.isFinite(n) || n < 1) throw validate.httpError(400, 'ttl_seconds must be a positive integer');
    ttl = Math.min(Math.max(n, config.minTtlSeconds), config.maxTtlSeconds);
  }
  store.sweepExpired();
  if (store.size >= config.maxTotalPreviews) throw validate.httpError(429, 'global preview limit reached, try again shortly');
  if (store.countByApiKeyId(identity.apiKeyId) >= config.maxConcurrentPerKey) {
    throw validate.httpError(429, 'per-key concurrent preview limit reached: max ' + config.maxConcurrentPerKey + ' active previews');
  }
  const subdomain = store.generateSubdomain();
  const now = Date.now();
  const entry = {
    subdomain: subdomain,
    targetUrl: checked.urlObj.toString(),
    targetUrlObj: checked.urlObj,
    hostname: checked.hostname,
    apiKeyId: identity.apiKeyId,
    createdAtMs: now,
    expiresAtMs: now + ttl * 1000,
    ttlSeconds: ttl
  };
  store.create(entry);
  sendJson(res, 201, toPublic(entry));
}

async function handleListPreviews(req, res) {
  const identity = await auth.authenticate(req);
  const list = store.listByApiKeyId(identity.apiKeyId).map(toPublic);
  sendJson(res, 200, { previews: list, count: list.length });
}

async function handleGetPreview(req, res, subdomain) {
  const identity = await auth.authenticate(req);
  const result = lookupPreview(subdomain);
  if (result.state === 'missing') throw validate.httpError(404, 'preview not found');
  if (result.state === 'expired') throw validate.httpError(410, 'preview expired');
  if (result.entry.apiKeyId !== identity.apiKeyId) throw validate.httpError(404, 'preview not found');
  sendJson(res, 200, toPublic(result.entry));
}

async function handleDeletePreview(req, res, subdomain) {
  const identity = await auth.authenticate(req);
  const result = lookupPreview(subdomain);
  if (result.state !== 'ok') throw validate.httpError(404, 'preview not found');
  if (result.entry.apiKeyId !== identity.apiKeyId) throw validate.httpError(404, 'preview not found');
  store.delete(subdomain);
  sendJson(res, 200, { deleted: true, subdomain: subdomain });
}

async function handleRequest(req, res) {
  const host = getHost(req);
  const subdomain = extractPreviewSubdomain(host);
  if (subdomain !== null) {
    if (!subdomain || subdomain.indexOf('.') !== -1) {
      proxy.sendPreviewError(req, res, 404, 'Not Found', 'This preview subdomain does not exist.');
      return;
    }
    const result = lookupPreview(subdomain);
    if (result.state === 'ok') { await proxy.proxyHttp(req, res, result.entry); return; }
    if (result.state === 'expired') {
      proxy.sendPreviewError(req, res, 410, 'Preview Expired', 'This 5-minute preview has expired. Create a new one from Meldrix.');
      return;
    }
    proxy.sendPreviewError(req, res, 404, 'Not Found', 'This preview does not exist or has expired.');
    return;
  }
  let urlObj;
  try { urlObj = new URL(req.url || '/', 'http://internal'); } catch (e) { sendJson(res, 400, { error: 'bad request' }); return; }
  const pathname = urlObj.pathname;
  try {
    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { status: 'ok', service: 'meldrix-temp-preview', base_domain: config.baseDomain, active_previews: store.size, uptime_seconds: Math.floor((Date.now() - startedAtMs) / 1000), timestamp: new Date().toISOString() });
      return;
    }
    if (req.method === 'GET' && pathname === '/') {
      const accept = String(req.headers.accept || '');
      if (accept.indexOf('text/html') !== -1) {
        const body = landingHtml();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body) });
        res.end(body);
      } else {
        sendJson(res, 200, { service: 'meldrix-temp-preview', base_domain: config.baseDomain, docs: 'POST /api/temp-preview with Authorization: Bearer <API_KEY> and {"target_url":"https://example.com"}', health: '/health' });
      }
      return;
    }
    if (req.method === 'GET' && (pathname === '/docs' || pathname === '/docs.html')) { serveStaticPage(res, 'docs.html'); return; }
    if (req.method === 'GET' && pathname === '/index.html') { serveStaticPage(res, 'index.html'); return; }
    if (req.method === 'POST' && pathname === '/api/temp-preview') { await handleCreatePreview(req, res); return; }
    if (req.method === 'GET' && pathname === '/api/temp-previews') { await handleListPreviews(req, res); return; }
    const m = pathname.match(/^\/api\/temp-preview\/([a-z0-9-]+)$/i);
    if (m && req.method === 'GET') { await handleGetPreview(req, res, m[1]); return; }
    if (m && req.method === 'DELETE') { await handleDeletePreview(req, res, m[1]); return; }
    sendJson(res, 404, { error: 'not found', path: pathname });
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
    else res.destroy(err);
  }
}

const server = http.createServer(function(req, res) {
  handleRequest(req, res).catch(function(err) {
    console.error(err);
    if (!res.headersSent) sendError(res, err);
  });
});

server.on('upgrade', async function(req, socket, head) {
  try {
    const host = getHost(req);
    const subdomain = extractPreviewSubdomain(host);
    if (subdomain === null || !subdomain || subdomain.indexOf('.') !== -1) { socket.destroy(); return; }
    const result = lookupPreview(subdomain);
    if (result.state === 'expired') {
      socket.write('HTTP/1.1 410 Gone\r\nContent-Type: text/plain\r\nContent-Length: 16\r\nConnection: close\r\n\r\nPreview expired');
      socket.end();
      return;
    }
    if (result.state !== 'ok') {
      socket.write('HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: 14\r\nConnection: close\r\n\r\nPreview missing');
      socket.end();
      return;
    }
    try { await validate.recheckTarget(result.entry); } catch (e) { socket.destroy(); return; }
    proxy.proxyUpgrade(req, socket, head, result.entry);
  } catch (e) {
    socket.destroy();
  }
});

const cleanupTimer = setInterval(function() {
  const removed = store.sweepExpired();
  if (removed > 0) console.log('[cleanup] removed ' + removed + ' expired preview(s)');
}, config.cleanupIntervalMs);
if (cleanupTimer.unref) cleanupTimer.unref();

server.listen(config.port, config.host, function() {
  console.log('meldrix-temp-preview listening on http://' + config.host + ':' + config.port);
  console.log('base_domain=' + config.baseDomain + ' default_ttl=' + config.defaultTtlSeconds + 's max_ttl=' + config.maxTtlSeconds + 's');
  console.log('auth_mode=' + (config.apiKeyValidateUrl ? 'remote-validate-url' : (config.apiKeys.size ? 'local-api-keys' : (config.allowUnauthenticatedDev ? 'dev-anon' : 'MISCONFIGURED-no-keys'))));
  console.log('allow_private_targets=' + config.allowPrivateTargets + ' max_concurrent_per_key=' + config.maxConcurrentPerKey + ' rate_per_min=' + config.rateLimitPerMinute);
});

function stopServer(signal) {
  console.log('received ' + signal + ', stopping');
  clearInterval(cleanupTimer);
  server.close(function() { process.exit(0); });
  setTimeout(function(){ process.exit(0); }, 5000).unref();
}
process.on('SIGTERM', function(){ stopServer('SIGTERM'); });
process.on('SIGINT', function(){ stopServer('SIGINT'); });

module.exports = { server: server, store: store };
