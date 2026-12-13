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
  throw new Error('service did not become healthy');
}
function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('ok - ' + msg);
}

async function main() {
  const target = http.createServer(function(req, res) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('hello from target ' + req.url + ' host=' + (req.headers.host || ''));
  });
  await new Promise(function(r){ target.listen(18081, '127.0.0.1', r); });
  console.log('target listening on 18081');

  const env = Object.assign({}, process.env, {
    PORT: '18080', HOST: '127.0.0.1', BASE_DOMAIN: 'p.meldrixai.xyz',
    API_KEYS: 'testkey123', ALLOW_PRIVATE_TARGETS: 'true',
    DEFAULT_TTL_SECONDS: '300', MAX_TTL_SECONDS: '300', MIN_TTL_SECONDS: '1',
    RATE_LIMIT_PER_MINUTE: '30', MAX_CONCURRENT_PER_KEY: '5'
  });
  const child = spawn(process.execPath, ['src/server.js'], { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', function(d){ process.stdout.write('[svc] ' + d); });
  child.stderr.on('data', function(d){ process.stderr.write('[svc-err] ' + d); });

  try {
    const health = await waitHealth(18080);
    assert(health.status === 200, 'GET /health 200');
    console.log('health body: ' + health.body);

    const noAuth = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target_url: 'http://127.0.0.1:18081/hello' }) });
    assert(noAuth.status === 401, 'POST without API key returns 401, got ' + noAuth.status);

    const created = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer testkey123' }, body: JSON.stringify({ target_url: 'http://127.0.0.1:18081/hello?x=1', ttl_seconds: 2 }) });
    assert(created.status === 201, 'POST /api/temp-preview returns 201, got ' + created.status + ' ' + created.body);
    const data = JSON.parse(created.body);
    console.log('created: ' + created.body);
    assert(data.preview_url === 'https://' + data.subdomain + '.p.meldrixai.xyz', 'preview_url shape');
    assert(data.ttl_seconds === 2, 'ttl_seconds echoed (2s test override)');
    assert(data.expires_at, 'expires_at present');
    assert(data.target_url.indexOf('127.0.0.1:18081') !== -1, 'target_url echoed');

    const proxied = await request({ host: '127.0.0.1', port: 18080, path: '/hello?x=1', method: 'GET', headers: { host: data.subdomain + '.p.meldrixai.xyz' } });
    assert(proxied.status === 200, 'proxy via subdomain returns 200, got ' + proxied.status);
    assert(proxied.body.indexOf('hello from target') !== -1, 'proxy body from target: ' + proxied.body);

    const missing = await request({ host: '127.0.0.1', port: 18080, path: '/', method: 'GET', headers: { host: 'pv-nope1234.p.meldrixai.xyz' } });
    assert(missing.status === 404, 'unknown subdomain returns 404, got ' + missing.status);

    console.log('waiting 2.4s for expiry...');
    await sleep(2400);
    const expired = await request({ host: '127.0.0.1', port: 18080, path: '/hello', method: 'GET', headers: { host: data.subdomain + '.p.meldrixai.xyz', accept: 'application/json' } });
    assert(expired.status === 410 || expired.status === 404, 'expired preview returns 410/404, got ' + expired.status + ' ' + expired.body);

    const capped = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview', method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'testkey123' }, body: JSON.stringify({ target_url: 'http://127.0.0.1:18081/hello', ttl_seconds: 9999 }) });
    assert(capped.status === 201, 'X-API-Key auth works, got ' + capped.status);
    const cappedData = JSON.parse(capped.body);
    assert(cappedData.ttl_seconds === 300, 'ttl capped to MAX_TTL_SECONDS=300, got ' + cappedData.ttl_seconds);

    const del = await request({ host: '127.0.0.1', port: 18080, path: '/api/temp-preview/' + cappedData.subdomain, method: 'DELETE', headers: { authorization: 'Bearer testkey123' } });
    assert(del.status === 200, 'DELETE preview returns 200, got ' + del.status);

    console.log('\nSMOKE TEST PASSED');
  } finally {
    child.kill('SIGTERM');
    target.close();
    await sleep(300);
  }
}
main().catch(function(e){ console.error(e); process.exit(1); });
