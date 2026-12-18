'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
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
  for (let i = 0; i < 60; i++) {
    try { const r = await request({ host:'127.0.0.1', port:port, path:'/health', method:'GET' }); if (r.status === 200) return r; } catch(e) {}
    await sleep(200);
  }
  throw new Error('service did not become healthy on port ' + port);
}
function assert(cond, msg) { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('ok - ' + msg); }

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meldrix-persist-'));
  const dbPath = path.join(dir, 'previews.sqlite');
  const target = http.createServer(function(req, res) {
    if (req.url === '/redirect') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('hello from target ' + req.url);
  });
  await new Promise(function(r){ target.listen(18091, '127.0.0.1', r); });

  function env(port, overrides) {
    return Object.assign({}, process.env, {
      PORT: String(port), HOST: '127.0.0.1', BASE_DOMAIN: 'p.example.com',
      API_KEYS: 'testkey123', ALLOW_PRIVATE_TARGETS: 'true',
      STORAGE_BACKEND: 'sqlite', SQLITE_PATH: dbPath,
      DEFAULT_TTL_SECONDS: '0', MIN_TTL_SECONDS: '1', MAX_TTL_SECONDS: '0',
      RATE_LIMIT_PER_MINUTE: '100', MAX_CONCURRENT_PER_KEY: '50'
    }, overrides || {});
  }
  function start(port, overrides) {
    const child = spawn(process.execPath, ['src/server.js'], { env: env(port, overrides), stdio: ['ignore','pipe','pipe'] });
    child.stderr.on('data', function(d){ process.stderr.write('[svc-err] ' + d); });
    return child;
  }
  function create(port, body) {
    return request({ host:'127.0.0.1', port:port, path:'/api/temp-preview', method:'POST', headers:{'content-type':'application/json', authorization:'Bearer testkey123'}, body: JSON.stringify(body) });
  }
  function get(port, sub) {
    return request({ host:'127.0.0.1', port:port, path:'/api/temp-preview/' + sub, method:'GET', headers:{ authorization:'Bearer testkey123' } });
  }

  let svc = start(18090);
  try {
    const health = await waitHealth(18090);
    const h = JSON.parse(health.body);
    assert(h.unlimited_ttl_enabled === true && h.max_ttl_seconds === 0, 'unlimited TTL enabled in /health');
    assert(h.storage_backend === 'sqlite', 'SQLite backend reported');

    const created = await create(18090, { target_url: 'http://127.0.0.1:18091/hello' });
    assert(created.status === 201, 'unlimited preview created, got ' + created.status + ' ' + created.body);
    const p = JSON.parse(created.body);
    assert(p.ttl_seconds === 0 && p.expires_at === null, 'unlimited preview has ttl 0 and expires_at null');

    const custom = await create(18090, { target_url: 'http://127.0.0.1:18091/hello', ttl_seconds: 120 });
    assert(custom.status === 201, 'positive TTL still accepted in unlimited mode, got ' + custom.status);
    const cp = JSON.parse(custom.body);
    assert(cp.ttl_seconds === 120 && cp.expires_at !== null, 'positive TTL has real expiry');

    const short = await create(18090, { target_url: 'http://127.0.0.1:18091/hello', ttl_seconds: 2 });
    const sp = JSON.parse(short.body);
    assert(short.status === 201, 'short TTL preview created');

    // Restart with the same SQLite file
    svc.kill('SIGTERM'); await sleep(600);
    svc = start(18090);
    await waitHealth(18090);

    const restored = await get(18090, p.subdomain);
    assert(restored.status === 200, 'unlimited preview survives restart, got ' + restored.status);
    const rp = JSON.parse(restored.body);
    assert(rp.expires_at === null && rp.target_url === p.target_url, 'restored preview keeps target and unlimited expiry');

    const restoredCustom = await get(18090, cp.subdomain);
    assert(restoredCustom.status === 200, 'timed preview survives restart');

    console.log('waiting 2.4s for short TTL to expire...');
    await sleep(2400);
    const expired = await get(18090, sp.subdomain);
    assert(expired.status === 410, 'expired preview restored as expired (410), got ' + expired.status + ' ' + expired.body);

    // Redirect validation: target redirects to cloud metadata
    const proxied = await request({ host:'127.0.0.1', port:18090, path:'/redirect', method:'GET', headers:{ host: p.subdomain + '.p.example.com' } });
    assert(proxied.status === 403, 'unsafe redirect destination blocked with 403, got ' + proxied.status + ' ' + proxied.body);
  } finally {
    svc.kill('SIGTERM');
    target.close();
    await sleep(400);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Security regression: private/metadata targets rejected when protection is on
  const secSvc = start(18092, { ALLOW_PRIVATE_TARGETS: 'false', DEFAULT_TTL_SECONDS: '300', MAX_TTL_SECONDS: '3600' });
  try {
    await waitHealth(18092);
    for (const bad of ['http://127.0.0.1:18091/', 'http://localhost:18091/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/']) {
      const r = await create(18092, { target_url: bad });
      assert(r.status === 400, 'blocked target ' + bad + ' returns 400, got ' + r.status);
    }
  } finally { secSvc.kill('SIGTERM'); await sleep(300); }

  console.log('\nPERSISTENCE & SECURITY TEST PASSED');
}
main().catch(function(e){ console.error(e); process.exit(1); });
