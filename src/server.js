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
const crypto = require('crypto');
const bridge = require('./bridge');
const storage = require('./storage');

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
function readJsonBody(req, limitBytes) {
  return new Promise(function(resolve, reject) {
    const chunks = [];
    let size = 0;
    req.on('data', function(chunk) {
      size += chunk.length;
      if (size > (limitBytes || 65536)) { reject(validate.httpError(413, 'request body too large')); req.destroy(); return; }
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
async function lookupPreview(subdomain) {
  const existing = await store.getIncludingExpired(subdomain);
  if (!existing) return { state: 'missing' };
  if (existing.expiresAtMs !== null && Date.now() >= existing.expiresAtMs) {
    await store.markExpired(subdomain);
    return { state: 'expired', entry: existing };
  }
  return { state: 'ok', entry: existing };
}
function escHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function injectConfig(html) {
  const cfg = {
    base_domain: config.baseDomain,
    default_ttl_seconds: config.defaultTtlSeconds,
    min_ttl_seconds: config.minTtlSeconds,
    max_ttl_seconds: config.maxTtlSeconds,
    unlimited_ttl_enabled: config.unlimitedTtl,
    storage_backend: config.storageBackend,
    served_by_api: true
  };
  return String(html).replace(/window\.MP_CONFIG = \{[^}]*\};/, 'window.MP_CONFIG = ' + JSON.stringify(cfg) + ';');
}
function landingHtml() {
  try { return injectConfig(fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8')); } catch (e) {}
  return '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="/logo.svg" type="image/svg+xml"><title>Meldrix Temp Preview</title></head>' +
    '<body style="font-family:system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;line-height:1.6">' +
    '<h1>Meldrix Temporary Preview</h1>' +
    '<p>Instant temporary previews at <code>*.' + escHtml(config.baseDomain) + '</code>. Default lifetime ' + config.defaultTtlSeconds + 's (configurable). No CLI, no login, no download.</p>' +
    '<p>Create one with a single API call:</p>' +
    '<pre style="background:#111;color:#eee;padding:16px;overflow:auto">curl -X POST https://' + escHtml(config.baseDomain) + '/api/temp-preview \\\n' +
    '  -H "Authorization: Bearer YOUR_MELDRIX_API_KEY" \\\n' +
    '  -H "Content-Type: application/json" \\\n' +
    '  -d \'{"target_url":"https://example.com"}\'</pre>' +
    '<p>Health: <a href="/health">/health</a></p></body></html>';
}

function serveStaticPage(res, fileName) {
  const filePath = path.join(process.cwd(), 'public', fileName);
  fs.readFile(filePath, function(err, data) {
    if (err) { sendJson(res, 404, { error: 'page not found' }); return; }
    const injectable = fileName === 'index.html' || fileName === 'docs.html' || fileName === 'status.html';
    const body = injectable ? Buffer.from(injectConfig(String(data))) : data;
    const cacheControl = fileName === 'index.html' ? 'no-cache' : 'public, max-age=300';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': cacheControl });
    res.end(body);
  });
}

function serveStaticAsset(res, fileName, contentType) {
  const filePath = path.join(process.cwd(), 'public', fileName);
  fs.readFile(filePath, function(err, data) {
    if (err) { sendJson(res, 404, { error: 'asset not found' }); return; }
    res.writeHead(200, { 'content-type': contentType, 'cache-control': 'public, max-age=3600' });
    res.end(data);
  });
}
function serveBridgeFile(res, fileName, contentType) {
  const filePath = path.join(process.cwd(), 'bridge', fileName);
  fs.readFile(filePath, function(err, data) {
    if (err) { sendJson(res, 404, { error: 'bridge file not found' }); return; }
    res.writeHead(200, { 'content-type': contentType, 'cache-control': 'public, max-age=300' });
    res.end(data);
  });
}

async function handleCreatePreview(req, res) {
  const identity = await auth.authenticate(req);
  auth.checkRateLimit(identity.apiKeyId);
  const body = await readJsonBody(req);
  let ttl = config.defaultTtlSeconds;
  const ttlRaw = body.ttl_seconds !== undefined ? body.ttl_seconds : body.ttlSeconds;
  if (ttlRaw !== undefined && ttlRaw !== null) {
    const n = Number(ttlRaw);
    if (!Number.isSafeInteger(n) || n < 0) throw validate.httpError(400, 'ttl_seconds must be a non-negative integer');
    if (n === 0 && !config.unlimitedTtl) throw validate.httpError(400, 'ttl_seconds=0 requires MAX_TTL_SECONDS=0 (unlimited mode)');
    if (n > 0 && n < config.minTtlSeconds) throw validate.httpError(400, 'ttl_seconds must be at least ' + config.minTtlSeconds + ' seconds');
    if (n > 0 && config.maxTtlSeconds !== 0 && n > config.maxTtlSeconds) throw validate.httpError(400, 'ttl_seconds must be at most ' + config.maxTtlSeconds + ' seconds');
    ttl = n;
  }
  await store.sweepExpired();
  if ((await store.countActive()) >= config.maxTotalPreviews) throw validate.httpError(429, 'global preview limit reached, try again shortly');
  if ((await store.countActiveByOwner(identity.apiKeyId)) >= config.maxConcurrentPerKey) {
    throw validate.httpError(429, 'per-key concurrent preview limit reached: max ' + config.maxConcurrentPerKey + ' active previews');
  }
  const subdomain = await store.generateSubdomain();
  const now = Date.now();
  const isLocalhost = body.mode === 'localhost' || body.local_port !== undefined || body.localPort !== undefined;
  if (isLocalhost) {
    const localPort = parseInt(body.local_port !== undefined ? body.local_port : body.localPort, 10);
    if (!Number.isFinite(localPort) || localPort < 1 || localPort > 65535) throw validate.httpError(400, 'local_port must be an integer between 1 and 65535');
    const localHostRaw = String(body.local_host || body.localHost || '127.0.0.1').toLowerCase();
    if (localHostRaw !== '127.0.0.1' && localHostRaw !== 'localhost' && localHostRaw !== '::1') throw validate.httpError(400, 'local_host must be a loopback address');
    const bridgeToken = crypto.randomBytes(24).toString('hex');
    const targetUrl = 'http://' + localHostRaw + ':' + localPort;
    const entry = {
      id: crypto.randomUUID(),
      subdomain: subdomain,
      domainId: null,
      status: 'active',
      targetUrl: targetUrl,
      targetUrlObj: new URL(targetUrl),
      hostname: localHostRaw,
      apiKeyId: identity.apiKeyId,
      createdAtMs: now,
      expiresAtMs: ttl === 0 ? null : now + ttl * 1000,
      ttlSeconds: ttl,
      mode: 'localhost',
      localPort: localPort,
      localHost: localHostRaw,
      bridgeTokenHash: bridge.hashToken(bridgeToken)
    };
    bridge.initEntry(entry);
    await store.create(entry);
    const out = toPublic(entry);
    out.bridge_token = bridgeToken;
    out.bridge_command = 'curl -fsSL https://' + config.baseDomain + '/bridge.js -o bridge.js && node bridge.js --server https://' + config.baseDomain + ' --id ' + subdomain + ' --token ' + bridgeToken + ' --port ' + localPort;
    out.bridge_command_python = 'curl -fsSL https://' + config.baseDomain + '/bridge.py -o bridge.py && python3 bridge.py --server https://' + config.baseDomain + ' --id ' + subdomain + ' --token ' + bridgeToken + ' --port ' + localPort;
    sendJson(res, 201, out);
    return;
  }
  const targetRaw = body.target_url || body.targetUrl || body.url;
  const checked = await validate.validateTargetUrl(targetRaw);
  const entry = {
    id: crypto.randomUUID(),
    subdomain: subdomain,
    domainId: null,
    status: 'active',
    targetUrl: checked.urlObj.toString(),
    targetUrlObj: checked.urlObj,
    hostname: checked.hostname,
    apiKeyId: identity.apiKeyId,
    createdAtMs: now,
    expiresAtMs: ttl === 0 ? null : now + ttl * 1000,
    ttlSeconds: ttl,
    mode: 'public'
  };
  bridge.initEntry(entry);
  await store.create(entry);
  sendJson(res, 201, toPublic(entry));
}

async function handleListPreviews(req, res) {
  const identity = await auth.authenticate(req);
  const list = (await store.listActiveByOwner(identity.apiKeyId)).map(toPublic);
  sendJson(res, 200, { previews: list, count: list.length });
}

async function handleGetPreview(req, res, subdomain) {
  const identity = await auth.authenticate(req);
  const result = await lookupPreview(subdomain);
  if (result.state === 'missing') throw validate.httpError(404, 'preview not found');
  if (result.state === 'expired') throw validate.httpError(410, 'preview expired');
  if (result.entry.apiKeyId !== identity.apiKeyId) throw validate.httpError(404, 'preview not found');
  sendJson(res, 200, toPublic(result.entry));
}

async function handleDeletePreview(req, res, subdomain) {
  const identity = await auth.authenticate(req);
  const result = await lookupPreview(subdomain);
  if (result.state !== 'ok') throw validate.httpError(404, 'preview not found');
  if (result.entry.apiKeyId !== identity.apiKeyId) throw validate.httpError(404, 'preview not found');
  if (result.entry.mode === 'localhost') bridge.failPending(result.entry, 'Preview deleted');
  await store.delete(subdomain);
  sendJson(res, 200, { deleted: true, subdomain: subdomain });
}

function getBridgeToken(req, urlObj) {
  const headerToken = req.headers['x-bridge-token'] || '';
  if (headerToken) return String(headerToken);
  return urlObj.searchParams.get('token') || '';
}
async function getBridgeEntry(req, urlObj, subdomain) {
  const result = await lookupPreview(subdomain);
  if (result.state === 'missing') throw validate.httpError(404, 'preview not found');
  if (result.state === 'expired') throw validate.httpError(410, 'preview expired');
  if (result.entry.mode !== 'localhost') throw validate.httpError(400, 'preview is not a localhost bridge preview');
  const token = getBridgeToken(req, urlObj);
  if (!bridge.tokenMatches(result.entry, token)) throw validate.httpError(401, 'invalid bridge token');
  bridge.touch(result.entry);
  return result.entry;
}
async function handleBridgePoll(req, res, subdomain, urlObj) {
  const entry = await getBridgeEntry(req, urlObj, subdomain);
  bridge.pollStarted(entry);
  const heartbeat = setInterval(function() { bridge.touch(entry); }, 2000);
  if (heartbeat.unref) heartbeat.unref();
  let pollDone = false;
  function endPoll() {
    if (pollDone) return;
    pollDone = true;
    clearInterval(heartbeat);
    bridge.pollEnded(entry);
  }
  if (req.socket) req.socket.on('close', endPoll);
  res.on('close', endPoll);
  try {
    const task = await bridge.waitForTask(entry, config.bridgePollTimeoutMs);
    if (!task) {
      const check = await lookupPreview(subdomain);
      if (check.state === 'expired') throw validate.httpError(410, 'preview expired');
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    sendJson(res, 200, { task: task });
  } finally {
    endPoll();
  }
}
async function handleBridgeResult(req, res, subdomain, urlObj) {
  const entry = await getBridgeEntry(req, urlObj, subdomain);
  const body = await readJsonBody(req, 15728640);
  if (!body.reqId) throw validate.httpError(400, 'reqId is required');
  const ok = bridge.submitResult(entry, body);
  sendJson(res, 200, { ok: ok });
}

// Streaming bridge uplink: the bridge client opens ONE long-lived POST per
// streaming visitor request and writes NDJSON frames as the local app emits
// bytes (head / chunk / end / error, see src/bridge.js). Frames are written
// to the visitor response immediately; nothing is buffered here beyond a
// single partial line. Same bridge-token auth, TTL and isolation as poll and
// result: the token is checked against this preview, and reqId must name a
// pending streaming request of this same preview.
const BRIDGE_STREAM_MAX_LINE_BYTES = 2097152;
async function handleBridgeStream(req, res, subdomain, urlObj) {
  const entry = await getBridgeEntry(req, urlObj, subdomain);
  const reqId = String(req.headers['x-bridge-req-id'] || urlObj.searchParams.get('reqId') || '');
  if (!reqId) throw validate.httpError(400, 'x-bridge-req-id header is required');
  if (!bridge.hasPendingStream(entry, reqId)) {
    throw validate.httpError(404, 'no pending streaming request with that reqId (already finished, timed out, or on another instance)');
  }
  bridge.streamStarted(entry);
  res.writeHead(200, {
    'content-type': 'application/x-ndjson',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no'
  });
  if (res.flushHeaders) res.flushHeaders();
  if (res.socket && res.socket.setNoDelay) res.socket.setNoDelay(true);
  let settled = false;
  const heartbeat = setInterval(function() {
    bridge.touch(entry);
    // Visitor left or the stream went idle: stop holding this uplink open.
    if (!settled && !bridge.hasPendingStream(entry, reqId)) { req.destroy(); return; }
    try { res.write('{"type":"ping"}\n'); } catch (e) {}
  }, 15000);
  if (heartbeat.unref) heartbeat.unref();
  let buffer = '';
  try {
    req.setEncoding('utf8');
    for await (const piece of req) {
      buffer += piece;
      if (buffer.length > BRIDGE_STREAM_MAX_LINE_BYTES && buffer.indexOf('\n') === -1) {
        throw validate.httpError(413, 'bridge stream frame too large');
      }
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        if (line.length > BRIDGE_STREAM_MAX_LINE_BYTES) throw validate.httpError(413, 'bridge stream frame too large');
        let frame;
        try { frame = JSON.parse(line); } catch (e) { throw validate.httpError(400, 'invalid NDJSON frame'); }
        if (frame.reqId && frame.reqId !== reqId) throw validate.httpError(400, 'frame reqId does not match x-bridge-req-id');
        const outcome = await bridge.streamFrame(entry, reqId, frame);
        if (outcome === 'invalid') throw validate.httpError(400, 'invalid bridge stream frame: ' + String(frame.type || ''));
        if (outcome !== 'ok') { settled = true; buffer = ''; break; }
      }
      if (settled) break;
    }
  } catch (err) {
    // Uplink died, or a bad/oversized frame. If the visitor is still waiting,
    // fail the stream below; the bridge only needs a plain close.
    if (!settled && err && err.statusCode) {
      try { res.write(JSON.stringify({ type: 'error', error: err.message }) + '\n'); } catch (e) {}
    }
  } finally {
    clearInterval(heartbeat);
    if (!settled) bridge.streamDisconnected(entry, reqId);
    bridge.streamEnded(entry);
    if (!res.writableEnded) {
      try { res.end('{"type":"done"}\n'); } catch (e) { res.destroy(); }
    }
  }
}

async function handleRequest(req, res) {
  const host = getHost(req);
  const subdomain = extractPreviewSubdomain(host);
  if (subdomain !== null) {
    if (!subdomain || subdomain.indexOf('.') !== -1) {
      proxy.sendPreviewError(req, res, 404, 'Not Found', 'This preview subdomain does not exist.');
      return;
    }
    const result = await lookupPreview(subdomain);
    if (result.state === 'ok') {
      if (result.entry.mode === 'localhost') { await proxy.proxyViaBridge(req, res, result.entry); return; }
      await proxy.proxyHttp(req, res, result.entry); return;
    }
    if (result.state === 'expired') {
      proxy.sendPreviewError(req, res, 410, 'Preview Expired', 'This temporary preview has expired. Create a new one.');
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
      sendJson(res, 200, { status: 'ok', service: 'meldrix-temp-preview', base_domain: config.baseDomain, active_previews: await store.countActive(), default_ttl_seconds: config.defaultTtlSeconds, min_ttl_seconds: config.minTtlSeconds, max_ttl_seconds: config.maxTtlSeconds, unlimited_ttl_enabled: config.unlimitedTtl, storage_backend: config.storageBackend, uptime_seconds: Math.floor((Date.now() - startedAtMs) / 1000), timestamp: new Date().toISOString() });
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
    if (req.method === 'GET' && pathname === '/status') { serveStaticPage(res, 'status.html'); return; }
    if (req.method === 'GET' && pathname === '/logo.svg') { serveStaticAsset(res, 'logo.svg', 'image/svg+xml'); return; }
    if (req.method === 'GET' && pathname === '/index.html') { serveStaticPage(res, 'index.html'); return; }
    if (req.method === 'GET' && pathname === '/bridge.js') { serveBridgeFile(res, 'bridge.js', 'text/javascript; charset=utf-8'); return; }
    if (req.method === 'GET' && pathname === '/bridge.py') { serveBridgeFile(res, 'bridge.py', 'text/x-python; charset=utf-8'); return; }
    const bridgePollMatch = pathname.match(/^\/api\/temp-preview\/([a-z0-9-]+)\/bridge\/poll$/i);
    if (bridgePollMatch && req.method === 'GET') { await handleBridgePoll(req, res, bridgePollMatch[1], urlObj); return; }
    const bridgeResultMatch = pathname.match(/^\/api\/temp-preview\/([a-z0-9-]+)\/bridge\/result$/i);
    if (bridgeResultMatch && req.method === 'POST') { await handleBridgeResult(req, res, bridgeResultMatch[1], urlObj); return; }
    const bridgeStreamMatch = pathname.match(/^\/api\/temp-preview\/([a-z0-9-]+)\/bridge\/stream$/i);
    if (bridgeStreamMatch && req.method === 'POST') { await handleBridgeStream(req, res, bridgeStreamMatch[1], urlObj); return; }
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
    const result = await lookupPreview(subdomain);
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
    if (result.entry.mode === 'localhost') {
      socket.write('HTTP/1.1 501 Not Implemented\r\nContent-Type: text/plain\r\nContent-Length: 50\r\nConnection: close\r\n\r\nWebSocket proxy is not supported in localhost mode');
      socket.end();
      return;
    }
    await proxy.proxyUpgrade(req, socket, head, result.entry);
  } catch (e) {
    socket.destroy();
  }
});

const cleanupTimer = setInterval(function() {
  store.sweepExpired().then(function(removed) {
    if (removed > 0) console.log('[cleanup] marked ' + removed + ' preview(s) expired');
  }).catch(function(err) { console.error('[cleanup] failed:', err); });
}, config.cleanupIntervalMs);
if (cleanupTimer.unref) cleanupTimer.unref();

async function bootstrap() {
  const adapter = await storage.createAdapter(config);
  await store.init(adapter);
  server.listen(config.port, config.host, function() {
    console.log('meldrix-temp-preview listening on http://' + config.host + ':' + config.port);
    console.log('base_domain=' + config.baseDomain + ' default_ttl=' + config.defaultTtlSeconds + 's min_ttl=' + config.minTtlSeconds + 's max_ttl=' + config.maxTtlSeconds + 's');
    console.log('storage_backend=' + config.storageBackend + ' unlimited_ttl=' + config.unlimitedTtl);
    console.log('auth_mode=' + (config.apiKeyValidateUrl ? 'remote-validate-url' : (config.apiKeys.size ? 'local-api-keys' : (config.allowUnauthenticatedDev ? 'dev-anon' : 'MISCONFIGURED-no-keys'))));
    console.log('allow_private_targets=' + config.allowPrivateTargets + ' max_concurrent_per_key=' + config.maxConcurrentPerKey + ' rate_per_min=' + config.rateLimitPerMinute);
  });
}
bootstrap().catch(function(err) { console.error('startup failed:', err); process.exit(1); });

function stopServer(signal) {
  console.log('received ' + signal + ', stopping');
  clearInterval(cleanupTimer);
  server.close(function() { store.close().finally(function(){ process.exit(0); }); });
  setTimeout(function(){ process.exit(0); }, 5000).unref();
}
process.on('SIGTERM', function(){ stopServer('SIGTERM'); });
process.on('SIGINT', function(){ stopServer('SIGINT'); });

module.exports = { server: server, store: store };
