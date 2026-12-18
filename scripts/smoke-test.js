'use strict';
const http = require('http');
const { spawn } = require('child_process');

function sleep(ms) { return new Promise(function(r){ setTimeout(r, ms); }); }
function request(opts) {
  return new Promise(function(resolve, reject) {
    const req = http.request(opts, function(res) {
      const chunks = [];
      res.on('data', function(c){ chunks.push(c); });
      res.on('end', function(){ resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }); });
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
async function waitHealth(port) {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await request({ host: '127.0.0.1', port: port, path: '/health', method: 'GET' });
      if (r.status === 200) return r;
    } catch (e) {}
    await sleep(200);
  }
  throw new Error('service did not become healthy on port ' + port);
}
function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('ok - ' + msg);
}
function baseEnv(overrides) {
  return Object.assign({}, process.env, {
    PORT: '18080', HOST: '127.0.0.1', BASE_DOMAIN: 'p.example.com',
    API_KEYS: 'testkey123', ALLOW_PRIVATE_TARGETS: 'true', SQLITE_PATH: process.env.TEST_SQLITE_PATH || './data/test-previews.sqlite',
    DEFAULT_TTL_SECONDS: '300', MIN_TTL_SECONDS: '2', MAX_TTL_SECONDS: '3600',
    RATE_LIMIT_PER_MINUTE: '30', MAX_CONCURRENT_PER_KEY: '5'
  }, overrides || {});
}
function cleanEnv(overrides) {
  const e = baseEnv(overrides);
  delete e.DEFAULT_TTL_SECONDS;
  delete e.MIN_TTL_SECONDS;
  delete e.MAX_TTL_SECONDS;
  return e;
}
function spawnService(env) {
  const child = spawn(process.execPath, ['src/server.js'], { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', function(d){ process.stdout.write('[svc] ' + d); });
  child.stderr.on('data', function(d){ process.stderr.write('[svc-err] ' + d); });
  return child;
}
async function expectStartupFailure(overrides, expectedText) {
  const child = spawn(process.execPath, ['src/server.js'], { env: baseEnv(overrides), stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', function(d){ err += d.toString(); });
  const code = await new Promise(function(resolve) {
    const timer = setTimeout(function(){ child.kill('SIGKILL'); resolve('timeout'); }, 4000);
    child.on('exit', function(c){ clearTimeout(timer); resolve(c); });
  });
  assert(code !== 0 && code !== 'timeout', 'invalid env rejected at startup: ' + JSON.stringify(overrides));
  assert(err.indexOf(expectedText) !== -1, 'startup error mentions "' + expectedText + '"');
}
function create(body, extraHeaders) {
  return request({
    host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json', authorization: 'Bearer testkey123' }, extraHeaders || {}),
    body: JSON.stringify(body)
  });
}
function del(subdomain) {
  return request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview/' + subdomain, method: 'DELETE', headers: { authorization: 'Bearer testkey123' } });
}

async function main() {
  const target = http.createServer(function(req, res) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('hello from target ' + req.url + ' host=' + (req.headers.host || ''));
  });
  await new Promise(function(r){ target.listen(18081, '127.0.0.1', r); });
  console.log('target listening on 18081');

  // --- Built-in defaults (no TTL env vars set) ---
  const defaultSvc = spawnService(cleanEnv({ PORT: '18082' }));
  try {
    const h = await waitHealth(18082);
    const d = JSON.parse(h.body);
    assert(d.default_ttl_seconds === 300, 'built-in DEFAULT_TTL_SECONDS is 300, got ' + d.default_ttl_seconds);
    assert(d.min_ttl_seconds === 5, 'built-in MIN_TTL_SECONDS is 5, got ' + d.min_ttl_seconds);
    assert(d.max_ttl_seconds === 3600, 'built-in MAX_TTL_SECONDS is 3600, got ' + d.max_ttl_seconds);
  } finally { defaultSvc.kill('SIGTERM'); }

  // --- Invalid environment configuration fails loudly ---
  await expectStartupFailure({ PORT: '18083', MIN_TTL_SECONDS: '10', MAX_TTL_SECONDS: '5' }, 'must be <=');
  await expectStartupFailure({ PORT: '18084', DEFAULT_TTL_SECONDS: '7200' }, 'must be at most');
  await expectStartupFailure({ PORT: '18085', MAX_TTL_SECONDS: 'abc' }, 'must be a non-negative integer');

  // --- 24-hour configuration works end to end ---
  const longSvc = spawnService(baseEnv({ PORT: '18086', DEFAULT_TTL_SECONDS: '3600', MIN_TTL_SECONDS: '30', MAX_TTL_SECONDS: '86400' }));
  try {
    await waitHealth(18086);
    const long = await request({ host: '127.0.0.1', port: 18086, path: '/api/temp-preview', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer testkey123' }, body: JSON.stringify({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: 86400 }) });
    assert(long.status === 201, 'MAX_TTL_SECONDS=86400 accepts ttl_seconds=86400, got ' + long.status + ' ' + long.body);
    const ld = JSON.parse(long.body);
    assert(ld.ttl_seconds === 86400, '24h ttl echoed exactly, got ' + ld.ttl_seconds);
    const ldelta = Date.parse(ld.expires_at) - Date.parse(ld.created_at);
    assert(ldelta === 86400000, '24h expires_at delta is 86400000ms, got ' + ldelta);
  } finally { longSvc.kill('SIGTERM'); }

  // --- Main service with explicit test TTL configuration ---
  const child = spawnService(baseEnv({}));
  try {
    const health = await waitHealth(18080);
    assert(health.status === 200, 'GET /health 200');
    const h = JSON.parse(health.body);
    assert(h.default_ttl_seconds === 300 && h.min_ttl_seconds === 2 && h.max_ttl_seconds === 3600,
      '/health reports configured TTL values, got ' + JSON.stringify(h));
    assert(h.unlimited_ttl_enabled === false && h.storage_backend === 'sqlite',
      '/health reports storage backend and unlimited flag, got ' + JSON.stringify(h));

    // /health must remain a pure JSON API endpoint
    assert((health.headers['content-type'] || '').indexOf('application/json') !== -1, '/health Content-Type is application/json');
    assert(h.status === 'ok' && typeof h.uptime_seconds === 'number', '/health JSON shape preserved');

    // /status is a separate HTML dashboard that reads /health
    const statusPage = await request({ host: '127.0.0.1', port: 18080, path: '/status', method: 'GET' });
    assert(statusPage.status === 200, 'GET /status 200, got ' + statusPage.status);
    assert((statusPage.headers['content-type'] || '').indexOf('text/html') !== -1, '/status Content-Type is text/html');
    assert(statusPage.body.indexOf('id="mUptime"') !== -1 && statusPage.body.indexOf("fetch('/health'") !== -1,
      '/status contains live dashboard markup and health fetch');
    assert(statusPage.body.indexOf('id="refreshBtn"') !== -1 && statusPage.body.indexOf('id="copyBtn"') !== -1,
      '/status has Refresh and Copy JSON controls');
    assert(statusPage.body.indexOf('Healthy') !== -1 && statusPage.body.indexOf('Degraded') !== -1 && statusPage.body.indexOf('Offline') !== -1,
      '/status documents Healthy / Degraded / Offline states');
    const logo = await request({ host: '127.0.0.1', port: 18080, path: '/logo.svg', method: 'GET' });
    assert(logo.status === 200, 'GET /logo.svg 200, got ' + logo.status);
    assert((logo.headers['content-type'] || '').indexOf('image/svg+xml') !== -1, '/logo.svg Content-Type is image/svg+xml');
    assert(logo.body.indexOf('M5 18V6l7 8 7-8v12') !== -1, '/logo.svg contains the M monogram');
    assert(statusPage.body.indexOf('M5 18V6l7 8 7-8v12') !== -1, '/status uses the M monogram logo');
    // Redesigned homepage: structure, preserved IDs, and honest error handling
    const home = await request({ host: '127.0.0.1', port: 18080, path: '/', method: 'GET', headers: { accept: 'text/html' } });
    assert(home.status === 200, 'GET / (HTML) 200, got ' + home.status);
    assert(home.body.indexOf('Instant previews.') !== -1 && home.body.indexOf('Without the setup.') !== -1, 'homepage has the new hero headline');
    for (const id of ['apiKeyInput','targetInput','localPortInput','targetField','localPortField','codeBlock','copyCodeBtn','responseBox','responseEmpty','responseBlock','statusBadge','countdown','previewLinkRow','previewLink','copyRespBtn','copyLinkBtn','bridgeRow','bridgeCommandText','copyBridgeBtn','sendBtn','testerHint','heroStatus']) {
      assert(home.body.indexOf('id="' + id + '"') !== -1, 'homepage preserves #' + id);
    }
    assert(home.body.indexOf('data-lang="curl"') !== -1 && home.body.indexOf('data-lang="powershell"') !== -1 && home.body.indexOf('data-lang="javascript"') !== -1 && home.body.indexOf('data-lang="python"') !== -1, 'all four code tabs present');
    assert(home.body.indexOf('data-mode="public"') !== -1 && home.body.indexOf('data-mode="localhost"') !== -1, 'both preview modes present');
    assert(home.body.indexOf('showNetworkError') !== -1 && home.body.indexOf('api-not-here') === -1, 'live failures are real errors, never a silent demo fallback');
    assert(home.body.indexOf('STATIC DEMO') !== -1, 'static demo mode is explicitly labelled');
    assert(home.body.indexOf('github.com/fahadmia02317/mmtunel') !== -1 && home.body.indexOf('MIT License') !== -1, 'open-source section has repo and MIT license');
    assert(home.body.indexOf('"served_by_api":true') !== -1, 'homepage receives live config injection');

    // Docs page: dynamic domain/TTL, all endpoints, honest example labelling
    const docs = await request({ host: '127.0.0.1', port: 18080, path: '/docs', method: 'GET' });
    assert(docs.status === 200, 'GET /docs 200, got ' + docs.status);
    for (const id of ['overview','architecture','authentication','ttl','localhost-bridge','security-limits','create','list','get-one','delete','bridge-poll','bridge-result','health','status','deployment','docker','vps','dns-tls','storage','vercel','vercel-limits','response-schema','status-codes']) {
      assert(docs.body.indexOf('id="' + id + '"') !== -1, 'docs has section #' + id);
    }
    for (const ep of ['/api/temp-preview','/api/temp-previews','/bridge/poll','/bridge/result','/health','/status']) {
      assert(docs.body.indexOf(ep) !== -1, 'docs documents ' + ep);
    }
    assert(docs.body.indexOf('__DOMAIN__') !== -1 && docs.body.indexOf('__DEFAULT_TTL__') !== -1, 'docs uses runtime config tokens');
    assert(docs.body.indexOf('EXAMPLE RESPONSE') !== -1, 'docs labels sample responses as examples');
    assert(docs.body.indexOf('Known limitation') !== -1, 'docs states DNS rebinding residual risk');
    assert(docs.body.indexOf('X-Meldrix-API-Key') !== -1, 'docs lists all three auth headers');
    assert(docs.body.indexOf('"served_by_api":true') !== -1, 'docs receives live config injection');
    assert(docs.body.indexOf('Deploy to Vercel') !== -1 && docs.body.indexOf('Self-hosting overview') !== -1, 'docs includes deployment and Vercel guides');
    assert(docs.body.indexOf('STORAGE_BACKEND') !== -1 && docs.body.indexOf('DATABASE_URL') !== -1, 'docs covers storage configuration');

    // Config injection uses the configured BASE_DOMAIN, not a hardcoded one
    const customSvc = spawnService(baseEnv({ PORT: '18087', BASE_DOMAIN: 'preview.example.com' }));
    try {
      await waitHealth(18087);
      const customHome = await request({ host: '127.0.0.1', port: 18087, path: '/', method: 'GET', headers: { accept: 'text/html' } });
      assert(customHome.body.indexOf('"base_domain":"preview.example.com"') !== -1, 'homepage uses configured BASE_DOMAIN');
      assert(customHome.body.indexOf('"default_ttl_seconds":300') !== -1, 'homepage uses configured TTL');
    } finally { customSvc.kill('SIGTERM'); }

    const healthAfterStatus = await request({ host: '127.0.0.1', port: 18080, path: '/health', method: 'GET' });
    assert((healthAfterStatus.headers['content-type'] || '').indexOf('application/json') !== -1,
      '/health still returns JSON after a /status request');

    const noAuth = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target_url: 'http://127.0.0.1:18081/hello' }) });
    assert(noAuth.status === 401, 'POST without API key returns 401, got ' + noAuth.status);

    // Default TTL when ttl_seconds is omitted
    const def = await create({ target_url: 'http://127.0.0.1:18081/hello?x=1' });
    assert(def.status === 201, 'POST without ttl_seconds returns 201, got ' + def.status + ' ' + def.body);
    const defData = JSON.parse(def.body);
    assert(defData.ttl_seconds === 300, 'omitted ttl_seconds uses DEFAULT_TTL_SECONDS=300, got ' + defData.ttl_seconds);
    const defDelta = Date.parse(defData.expires_at) - Date.parse(defData.created_at);
    assert(defDelta >= 299000 && defDelta <= 301000, 'expires_at is 300s after created_at, got ' + defDelta + 'ms');
    assert(defData.preview_url === 'https://' + defData.subdomain + '.p.example.com', 'preview_url shape');

    // Custom TTL within range
    const custom = await create({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: 120 });
    assert(custom.status === 201, 'custom ttl_seconds=120 returns 201, got ' + custom.status);
    const customData = JSON.parse(custom.body);
    assert(customData.ttl_seconds === 120, 'custom ttl_seconds echoed exactly, got ' + customData.ttl_seconds);
    const customDelta = Date.parse(customData.expires_at) - Date.parse(customData.created_at);
    assert(customDelta === 120000, 'custom expires_at is 120s after created_at, got ' + customDelta + 'ms');
    assert((await del(customData.subdomain)).status === 200, 'DELETE custom preview returns 200');

    // Minimum boundary (also used for the expiry check below)
    const min = await create({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: 2 });
    assert(min.status === 201, 'ttl_seconds at MIN_TTL_SECONDS=2 returns 201, got ' + min.status);
    const minData = JSON.parse(min.body);
    assert(minData.ttl_seconds === 2, 'minimum boundary ttl echoed, got ' + minData.ttl_seconds);

    const below = await create({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: 1 });
    assert(below.status === 400, 'ttl_seconds below MIN returns 400, got ' + below.status);
    assert(below.body.indexOf('at least 2') !== -1, 'below-min error names the minimum: ' + below.body);

    // Maximum boundary
    const max = await create({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: 3600 });
    assert(max.status === 201, 'ttl_seconds at MAX_TTL_SECONDS=3600 returns 201, got ' + max.status);
    const maxData = JSON.parse(max.body);
    assert(maxData.ttl_seconds === 3600, 'maximum boundary ttl echoed, got ' + maxData.ttl_seconds);
    assert((await del(maxData.subdomain)).status === 200, 'DELETE max preview returns 200');

    const above = await create({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: 3601 });
    assert(above.status === 400, 'ttl_seconds above MAX returns 400, got ' + above.status);
    assert(above.body.indexOf('at most 3600') !== -1, 'above-max error names the maximum: ' + above.body);

    // Invalid values are rejected, never silently adjusted
    for (const bad of [0, -1, 1.5, 'abc', '300abc']) {
      const r = await create({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: bad });
      assert(r.status === 400, 'invalid ttl_seconds ' + JSON.stringify(bad) + ' returns 400, got ' + r.status + ' ' + r.body);
    }

    // Proxy still works with the default-TTL preview
    const proxied = await request({ host: '127.0.0.1', port: 18080, path: '/hello?x=1', method: 'GET', headers: { host: defData.subdomain + '.p.example.com' } });
    assert(proxied.status === 200, 'proxy via subdomain returns 200, got ' + proxied.status);
    assert(proxied.body.indexOf('hello from target') !== -1, 'proxy body from target: ' + proxied.body);

    const missing = await request({ host: '127.0.0.1', port: 18080, path: '/', method: 'GET', headers: { host: 'pv-nope1234.p.example.com' } });
    assert(missing.status === 404, 'unknown subdomain returns 404, got ' + missing.status);

    // Expiration respects the configured (short) TTL
    console.log('waiting 2.4s for 2s TTL expiry...');
    await sleep(2400);
    const expired = await request({ host: '127.0.0.1', port: 18080, path: '/hello', method: 'GET', headers: { host: minData.subdomain + '.p.example.com', accept: 'application/json' } });
    assert(expired.status === 410 || expired.status === 404, 'expired preview returns 410/404, got ' + expired.status + ' ' + expired.body);
    const expiredHtml = await request({ host: '127.0.0.1', port: 18080, path: '/hello', method: 'GET', headers: { host: minData.subdomain + '.p.example.com', accept: 'text/html' } });
    assert(expiredHtml.body.indexOf('5 minutes') === -1, 'expired HTML page has no hardcoded 5-minute claim');
    assert(expiredHtml.body.indexOf('default lifetime of <b>300 seconds</b>') !== -1, 'expired HTML page reports configured default TTL');

    // X-API-Key auth still works
    const alt = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'testkey123' }, body: JSON.stringify({ target_url: 'http://127.0.0.1:18081/hello' }) });
    assert(alt.status === 201, 'X-API-Key auth works, got ' + alt.status);
    const altData = JSON.parse(alt.body);
    assert(altData.ttl_seconds === 300, 'X-API-Key preview uses default TTL, got ' + altData.ttl_seconds);
    assert((await del(altData.subdomain)).status === 200, 'DELETE preview returns 200');
    assert((await del(defData.subdomain)).status === 200, 'DELETE default preview returns 200');

    console.log('\nSMOKE TEST PASSED');
  } finally {
    child.kill('SIGTERM');
    target.close();
    await sleep(300);
  }
}
main().catch(function(e){ console.error(e); process.exit(1); });
