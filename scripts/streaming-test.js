'use strict';
/*
 * End-to-end streaming test for the localhost bridge.
 *
 * Proves the thing that was broken: a Server-Sent Events reply used to be
 * buffered whole by the bridge (first byte ~= last byte, and anything over
 * the 30s request timeout died). Here BRIDGE_REQUEST_TIMEOUT_MS is 3s while
 * the fake model streams for ~6s, so a pass means real chunk-by-chunk
 * delivery with an idle timeout, not a total cap.
 *
 *   node scripts/streaming-test.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SVC = 18090;
const TARGET = 18091;
function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }
function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('ok - ' + msg);
}
function request(opts) {
  return new Promise(function(resolve, reject) {
    const started = Date.now();
    const req = http.request(opts, function(res) {
      const chunks = [];
      const times = [];
      res.on('data', function(c) { chunks.push(c); times.push(Date.now() - started); });
      res.on('end', function() {
        resolve({
          status: res.statusCode, headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          chunkTimes: times, totalMs: Date.now() - started
        });
      });
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
function visitor(subdomain, pathName, opts) {
  const o = Object.assign({
    host: '127.0.0.1', port: SVC, path: pathName, method: 'GET',
    headers: { host: subdomain + '.p.example.com' }
  }, opts || {});
  o.headers = Object.assign({ host: subdomain + '.p.example.com' }, (opts || {}).headers || {});
  return request(o);
}
async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await request({ host: '127.0.0.1', port: SVC, path: '/health', method: 'GET' });
      if (r.status === 200) return;
    } catch (e) {}
    await sleep(200);
  }
  throw new Error('service did not become healthy');
}
async function createPreview() {
  const r = await request({
    host: '127.0.0.1', port: SVC, path: '/api/temp-preview', method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer testkey123' },
    body: JSON.stringify({ mode: 'localhost', local_port: TARGET, ttl_seconds: 120 })
  });
  assert(r.status === 201, 'localhost preview created, got ' + r.status);
  return JSON.parse(r.body);
}
function startBridge(command, file, data) {
  const child = spawn(command, [file, '--server', 'http://127.0.0.1:' + SVC,
    '--id', data.subdomain, '--token', data.bridge_token, '--port', String(TARGET)],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', function() {});
  child.stderr.on('data', function(d) { process.stderr.write('[bridge-err] ' + d); });
  return child;
}
function streamSse(res, count, everyMs, label) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  let i = 0;
  res.write('data: {"i":0,"label":"' + label + '"}\n\n');
  const timer = setInterval(function() {
    i++;
    if (i >= count) {
      clearInterval(timer);
      res.end('data: [DONE]\n\n');
      return;
    }
    res.write('data: {"i":' + i + ',"label":"' + label + '"}\n\n');
  }, everyMs);
  res.on('close', function() { clearInterval(timer); });
}

async function main() {
  const target = http.createServer(function(req, res) {
    const chunks = [];
    req.on('data', function(c) { chunks.push(c); });
    req.on('end', function() {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/sse') return streamSse(res, 12, 500, 'sse');
      if (req.url === '/sse-short') return streamSse(res, 6, 400, 'short');
      if (req.url === '/sse-long') return streamSse(res, 60, 500, 'long');
      if (req.url === '/v1/chat/completions') {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch (e) {}
        if (parsed.stream === true) return streamSse(res, 8, 400, 'chat');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ choices: [{ message: { content: 'buffered reply' } }] }));
      }
      if (req.url === '/boom') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        return res.end('local app exploded');
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'x-local': 'yes' });
      res.end('plain hello ' + req.url + (body ? ' body=' + body : ''));
    });
  });
  await new Promise(function(r) { target.listen(TARGET, '127.0.0.1', r); });

  const sqlitePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mmtunel-stream-')), 'previews.sqlite');
  const env = Object.assign({}, process.env, {
    PORT: String(SVC), HOST: '127.0.0.1', BASE_DOMAIN: 'p.example.com',
    API_KEYS: 'testkey123', ALLOW_PRIVATE_TARGETS: 'true', SQLITE_PATH: sqlitePath,
    DEFAULT_TTL_SECONDS: '300', MIN_TTL_SECONDS: '2', MAX_TTL_SECONDS: '3600',
    RATE_LIMIT_PER_MINUTE: '60', MAX_CONCURRENT_PER_KEY: '10',
    BRIDGE_OFFLINE_AFTER_MS: '3000', BRIDGE_POLL_TIMEOUT_MS: '3000',
    // Deliberately tiny: the 6s stream below can only pass on an idle timeout.
    BRIDGE_REQUEST_TIMEOUT_MS: '3000', BRIDGE_STREAM_IDLE_TIMEOUT_MS: '10000'
  });
  const svc = spawn(process.execPath, ['src/server.js'], { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
  svc.stdout.on('data', function() {});
  svc.stderr.on('data', function(d) { process.stderr.write('[svc-err] ' + d); });
  const children = [svc];

  try {
    await waitHealth();
    const data = await createPreview();
    children.push(startBridge(process.execPath, 'bridge/bridge.js', data));
    await sleep(1000);

    // 1. SSE via Accept: first chunk fast, last chunk ~6s later.
    const sse = await visitor(data.subdomain, '/sse', { headers: { accept: 'text/event-stream' } });
    console.log('   SSE chunk times ms: ' + sse.chunkTimes.join(',') + ' total=' + sse.totalMs);
    assert(sse.status === 200, 'SSE status 200, got ' + sse.status);
    assert(String(sse.headers['content-type']).indexOf('text/event-stream') !== -1, 'SSE content-type preserved');
    assert(sse.headers['x-accel-buffering'] === 'no', 'x-accel-buffering: no set');
    assert(!sse.headers['content-length'], 'no content-length on a stream');
    assert(sse.chunkTimes[0] < 1000, 'first SSE chunk under 1s, got ' + sse.chunkTimes[0] + 'ms');
    assert(sse.totalMs > 5000, 'stream really lasted over 5s (past the 3s request timeout), got ' + sse.totalMs + 'ms');
    assert(sse.chunkTimes.length >= 8, 'chunks arrived separately, got ' + sse.chunkTimes.length + ' reads');
    assert(sse.body.indexOf('"i":11') !== -1 && sse.body.indexOf('[DONE]') !== -1, 'whole SSE body intact');

    // 2. OpenAI-style JSON "stream": true, no SSE Accept header (curl / SDKs).
    const chat = await visitor(data.subdomain, '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fake', messages: [{ role: 'user', content: 'hi' }], stream: true })
    });
    console.log('   chat status=' + chat.status + ' body=' + chat.body.slice(0,200) + ' chunk times ms: ' + chat.chunkTimes.join(',') + ' total=' + chat.totalMs);
    assert(chat.status === 200 && chat.chunkTimes[0] < 1000 && chat.totalMs > 2500,
      'JSON stream:true streams chunk by chunk (first ' + chat.chunkTimes[0] + 'ms, total ' + chat.totalMs + 'ms)');

    // 3. Non-streaming is unchanged.
    const plain = await visitor(data.subdomain, '/hello?x=1');
    assert(plain.status === 200 && plain.body === 'plain hello /hello?x=1', 'plain GET unchanged: ' + plain.body);
    assert(plain.headers['content-length'] === String(Buffer.byteLength(plain.body)), 'buffered reply keeps content-length');
    assert(plain.headers['x-local'] === 'yes' && plain.headers['x-preview-via'] === 'localhost-bridge', 'buffered headers preserved');
    const buffered = await visitor(data.subdomain, '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fake', stream: false })
    });
    assert(buffered.status === 200 && buffered.body.indexOf('buffered reply') !== -1, 'stream:false stays buffered');
    const boom = await visitor(data.subdomain, '/boom', { headers: { accept: 'text/event-stream' } });
    assert(boom.status === 500 && boom.body.indexOf('exploded') !== -1, 'local 500 status/body pass through a stream');

    // 4. Visitor disconnects mid-stream; the bridge must stay usable.
    await new Promise(function(resolve) {
      const req = http.request({
        host: '127.0.0.1', port: SVC, path: '/sse-long', method: 'GET',
        headers: { host: data.subdomain + '.p.example.com', accept: 'text/event-stream' }
      }, function(res) {
        res.once('data', function() { req.destroy(); resolve(); });
      });
      req.on('error', function() { resolve(); });
      req.end();
    });
    await sleep(600);
    const after = await visitor(data.subdomain, '/hello');
    assert(after.status === 200, 'bridge still serves after a visitor disconnect, got ' + after.status);

    // 5. Stream endpoint auth: wrong token and unknown reqId are refused.
    const badToken = await request({
      host: '127.0.0.1', port: SVC, method: 'POST',
      path: '/api/temp-preview/' + data.subdomain + '/bridge/stream',
      headers: { 'x-bridge-token': 'wrong', 'x-bridge-req-id': 'abc' }, body: '{"type":"end"}\n'
    });
    assert(badToken.status === 401, 'stream uplink with wrong token returns 401, got ' + badToken.status);
    const unknown = await request({
      host: '127.0.0.1', port: SVC, method: 'POST',
      path: '/api/temp-preview/' + data.subdomain + '/bridge/stream',
      headers: { 'x-bridge-token': data.bridge_token, 'x-bridge-req-id': 'does-not-exist' }, body: '{"type":"end"}\n'
    });
    assert(unknown.status === 404, 'stream uplink for unknown reqId returns 404, got ' + unknown.status);

    // 6. Old bridge client: ignores task.stream, posts one buffered result.
    const old = await createPreview();
    const oldBridge = (async function() {
      for (let i = 0; i < 20; i++) {
        const poll = await request({
          host: '127.0.0.1', port: SVC, method: 'GET',
          path: '/api/temp-preview/' + old.subdomain + '/bridge/poll',
          headers: { 'x-bridge-token': old.bridge_token }
        });
        if (poll.status !== 200) continue;
        const task = JSON.parse(poll.body).task;
        if (!task) continue;
        await request({
          host: '127.0.0.1', port: SVC, method: 'POST',
          path: '/api/temp-preview/' + old.subdomain + '/bridge/result',
          headers: { 'x-bridge-token': old.bridge_token, 'content-type': 'application/json' },
          body: JSON.stringify({
            reqId: task.reqId, status: 200,
            headers: { 'content-type': 'text/event-stream' },
            bodyBase64: Buffer.from('data: from an old bridge\n\ndata: [DONE]\n\n').toString('base64')
          })
        });
        return task;
      }
      throw new Error('old bridge never got a task');
    })();
    await sleep(300);
    const oldResult = await visitor(old.subdomain, '/sse', { headers: { accept: 'text/event-stream' } });
    const oldTask = await oldBridge;
    assert(oldTask.stream === true, 'server marks the task stream:true');
    assert(oldResult.status === 200 && oldResult.body.indexOf('old bridge') !== -1,
      'old buffered bridge still answers a streaming request');

    // 7. Python bridge streams too.
    const py = await createPreview();
    children.push(startBridge('python3', 'bridge/bridge.py', py));
    await sleep(1000);
    const pySse = await visitor(py.subdomain, '/sse-short', { headers: { accept: 'text/event-stream' } });
    console.log('   python SSE chunk times ms: ' + pySse.chunkTimes.join(',') + ' total=' + pySse.totalMs);
    assert(pySse.status === 200 && pySse.chunkTimes[0] < 1000 && pySse.totalMs > 1800 && pySse.chunkTimes.length >= 4,
      'python bridge streams chunk by chunk');
    const pyPlain = await visitor(py.subdomain, '/hello');
    assert(pyPlain.status === 200 && pyPlain.body.indexOf('plain hello') !== -1, 'python bridge plain request unchanged');

    console.log('\nSTREAMING TEST PASSED');
  } finally {
    for (const child of children) child.kill('SIGTERM');
    target.close();
    await sleep(300);
  }
}
main().catch(function(e) { console.error(e); process.exit(1); });
