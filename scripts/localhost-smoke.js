'use strict';
const http = require('http');
const { spawn } = require('child_process');

function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }
function request(opts) {
  return new Promise(function(resolve, reject) {
    const req = http.request(opts, function(res) {
      const chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end', function() { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }); });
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
  throw new Error('service did not become healthy');
}
function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('ok - ' + msg);
}
function startBridge(id, token) {
  const child = spawn(process.execPath, ['bridge/bridge.js', '--server', 'http://127.0.0.1:18080', '--id', id, '--token', token, '--port', '18081'], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', function(d) { process.stdout.write('[bridge] ' + d); });
  child.stderr.on('data', function(d) { process.stderr.write('[bridge-err] ' + d); });
  return child;
}
function createLocal(body) {
  return request({
    host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer testkey123' },
    body: JSON.stringify(Object.assign({ mode: 'localhost', local_port: 18081 }, body || {}))
  });
}
function del(subdomain) {
  return request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview/' + subdomain, method: 'DELETE', headers: { authorization: 'Bearer testkey123' } });
}

async function main() {
  const target = http.createServer(function(req, res) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('hello from localhost target ' + req.url);
  });
  await new Promise(function(r) { target.listen(18081, '127.0.0.1', r); });
  console.log('target (simulated localhost app) listening on 18081');

  const env = Object.assign({}, process.env, {
    PORT: '18080', HOST: '127.0.0.1', BASE_DOMAIN: 'p.example.com',
    API_KEYS: 'testkey123', ALLOW_PRIVATE_TARGETS: 'true', SQLITE_PATH: process.env.TEST_SQLITE_PATH || './data/test-previews.sqlite',
    DEFAULT_TTL_SECONDS: '300', MIN_TTL_SECONDS: '2', MAX_TTL_SECONDS: '3600',
    RATE_LIMIT_PER_MINUTE: '30', MAX_CONCURRENT_PER_KEY: '5',
    BRIDGE_OFFLINE_AFTER_MS: '2000', BRIDGE_POLL_TIMEOUT_MS: '3000', BRIDGE_REQUEST_TIMEOUT_MS: '10000'
  });
  const child = spawn(process.execPath, ['src/server.js'], { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', function(d) { process.stdout.write('[svc] ' + d); });
  child.stderr.on('data', function(d) { process.stderr.write('[svc-err] ' + d); });
  let bridge = null;
  let bridge2 = null;

  try {
    const health = await waitHealth(18080);
    assert(health.status === 200, 'GET /health 200');
    const h = JSON.parse(health.body);
    assert(h.default_ttl_seconds === 300 && h.min_ttl_seconds === 2 && h.max_ttl_seconds === 3600,
      'localhost mode uses the same TTL config, got ' + JSON.stringify(h));

    const noAuth = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'localhost', local_port: 18081 }) });
    assert(noAuth.status === 401, 'localhost create without API key returns 401, got ' + noAuth.status);

    const badPort = await createLocal({ local_port: 99999 });
    assert(badPort.status === 400, 'invalid local_port returns 400, got ' + badPort.status);

    // Default TTL in localhost mode
    const def = await createLocal({});
    assert(def.status === 201, 'localhost create without ttl_seconds returns 201, got ' + def.status + ' ' + def.body);
    const defData = JSON.parse(def.body);
    assert(defData.ttl_seconds === 300, 'localhost omitted ttl uses DEFAULT_TTL_SECONDS=300, got ' + defData.ttl_seconds);
    assert((await del(defData.subdomain)).status === 200, 'DELETE default localhost preview returns 200');

    // Custom TTL in localhost mode
    const custom = await createLocal({ ttl_seconds: 120 });
    assert(custom.status === 201, 'localhost custom ttl_seconds=120 returns 201, got ' + custom.status);
    const customData = JSON.parse(custom.body);
    assert(customData.ttl_seconds === 120, 'localhost custom ttl echoed exactly, got ' + customData.ttl_seconds);
    assert((await del(customData.subdomain)).status === 200, 'DELETE custom localhost preview returns 200');

    // Invalid TTLs in localhost mode
    const tooLong = await createLocal({ ttl_seconds: 7200 });
    assert(tooLong.status === 400, 'localhost ttl above MAX returns 400, got ' + tooLong.status);
    assert(tooLong.body.indexOf('at most 3600') !== -1, 'localhost above-max error names the maximum: ' + tooLong.body);
    const tooShort = await createLocal({ ttl_seconds: 1 });
    assert(tooShort.status === 400, 'localhost ttl below MIN returns 400, got ' + tooShort.status);
    assert(tooShort.body.indexOf('at least 2') !== -1, 'localhost below-min error names the minimum: ' + tooShort.body);

    // Main bridge preview with a valid custom TTL
    const created = await createLocal({ ttl_seconds: 60 });
    assert(created.status === 201, 'POST localhost preview returns 201, got ' + created.status + ' ' + created.body);
    const data = JSON.parse(created.body);
    assert(data.mode === 'localhost', 'mode is localhost');
    assert(data.ttl_seconds === 60, 'localhost ttl_seconds echoed, got ' + data.ttl_seconds);
    assert(data.local_port === 18081, 'local_port echoed');
    assert(data.bridge_token && data.bridge_token.length >= 32, 'bridge_token present');
    assert(data.bridge_command && data.bridge_command.indexOf(data.bridge_token) !== -1, 'bridge_command contains token');
    assert(data.preview_url === 'https://' + data.subdomain + '.p.example.com', 'preview_url shape');

    const wrongToken = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview/' + data.subdomain + '/bridge/poll', method: 'GET', headers: { 'x-bridge-token': 'wrong-token-value' } });
    assert(wrongToken.status === 401, 'bridge poll with wrong token returns 401, got ' + wrongToken.status);

    bridge = startBridge(data.subdomain, data.bridge_token);
    await sleep(1200);

    const proxied = await request({ host: '127.0.0.1', port: 18080, path: '/hello?x=1', method: 'GET', headers: { host: data.subdomain + '.p.example.com' } });
    assert(proxied.status === 200, 'visitor request via bridge returns 200, got ' + proxied.status + ' ' + proxied.body);
    assert(proxied.body.indexOf('hello from localhost target') !== -1, 'body came from localhost target through bridge');
    assert(proxied.headers['x-preview-via'] === 'localhost-bridge', 'x-preview-via header set');

    bridge.kill('SIGTERM');
    bridge = null;
    await sleep(2600);
    const offline = await request({ host: '127.0.0.1', port: 18080, path: '/hello', method: 'GET', headers: { host: data.subdomain + '.p.example.com', accept: 'application/json' } });
    assert(offline.status === 502, 'bridge offline returns 502, got ' + offline.status + ' ' + offline.body);
    assert((await del(data.subdomain)).status === 200, 'DELETE main localhost preview returns 200');

    // Bridge expiration respects the configured TTL
    const created2 = await createLocal({ ttl_seconds: 2 });
    assert(created2.status === 201, 'short-TTL localhost preview returns 201, got ' + created2.status);
    const data2 = JSON.parse(created2.body);
    assert(data2.ttl_seconds === 2, 'short TTL echoed, got ' + data2.ttl_seconds);
    bridge2 = startBridge(data2.subdomain, data2.bridge_token);
    await sleep(1000);
    const proxied2 = await request({ host: '127.0.0.1', port: 18080, path: '/again', method: 'GET', headers: { host: data2.subdomain + '.p.example.com' } });
    assert(proxied2.status === 200, 'second bridge preview proxies, got ' + proxied2.status);
    console.log('waiting 2.6s for 2s TTL expiry...');
    await sleep(2600);
    const expired = await request({ host: '127.0.0.1', port: 18080, path: '/again', method: 'GET', headers: { host: data2.subdomain + '.p.example.com', accept: 'application/json' } });
    assert(expired.status === 410 || expired.status === 404, 'expired localhost preview returns 410/404, got ' + expired.status);
    const pollAfterExpiry = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview/' + data2.subdomain + '/bridge/poll', method: 'GET', headers: { 'x-bridge-token': data2.bridge_token } });
    assert(pollAfterExpiry.status === 404 || pollAfterExpiry.status === 410, 'bridge poll after TTL expiry returns 404/410, got ' + pollAfterExpiry.status);

    console.log('\nLOCALHOST BRIDGE SMOKE TEST PASSED');
  } finally {
    if (bridge) bridge.kill('SIGTERM');
    if (bridge2) bridge2.kill('SIGTERM');
    child.kill('SIGTERM');
    target.close();
    await sleep(300);
  }
}
main().catch(function(e) { console.error(e); process.exit(1); });
