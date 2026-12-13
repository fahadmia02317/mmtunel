'use strict';
/*
 * Meldrix Temp Preview - localhost bridge client (Node.js, standard library only)
 * No npm install needed. Run with a Node.js you already have:
 *   node bridge.js --server https://p.meldrixai.xyz --id pv-xxxxxxxx --token TOKEN --port 3000
 * It long-polls the preview service, forwards each visitor request to your
 * local app on 127.0.0.1:PORT, and posts the response back.
 */
const http = require('http');
const https = require('https');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out[key] = next; i++; }
      else out[key] = 'true';
    }
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const serverRaw = args.server || 'https://p.meldrixai.xyz';
const previewId = args.id || '';
const token = args.token || '';
const localPort = parseInt(args.port || '3000', 10);
const localHost = args.host || '127.0.0.1';
if (!previewId || !token || !Number.isFinite(localPort)) {
  console.error('Usage: node bridge.js --server https://p.meldrixai.xyz --id pv-xxxxxxxx --token TOKEN --port 3000');
  process.exit(2);
}
let serverUrl;
try { serverUrl = new URL(serverRaw); } catch (e) {
  console.error('Invalid --server URL: ' + serverRaw);
  process.exit(2);
}
const lib = serverUrl.protocol === 'https:' ? https : http;
let stopping = false;

function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

function serverRequest(method, pathName, bodyText, timeoutMs) {
  return new Promise(function(resolve, reject) {
    const headers = { 'x-bridge-token': token, accept: 'application/json' };
    let payload = null;
    if (bodyText !== null && bodyText !== undefined) {
      payload = Buffer.from(bodyText, 'utf8');
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    const req = lib.request({
      protocol: serverUrl.protocol,
      hostname: serverUrl.hostname,
      port: serverUrl.port || (serverUrl.protocol === 'https:' ? 443 : 80),
      method: method,
      path: pathName,
      headers: headers,
      timeout: timeoutMs
    }, function(res) {
      const chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end', function() {
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', function() { req.destroy(new Error('request timeout')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function executeTask(task) {
  return new Promise(function(resolve, reject) {
    const body = Buffer.from(task.bodyBase64 || '', 'base64');
    const headers = Object.assign({}, task.headers || {});
    headers.host = localHost + ':' + localPort;
    delete headers.connection;
    delete headers['content-length'];
    if (body.length > 0 || ['POST', 'PUT', 'PATCH'].indexOf(task.method) !== -1) {
      headers['content-length'] = String(body.length);
    }
    const req = http.request({
      hostname: localHost,
      port: localPort,
      method: task.method || 'GET',
      path: task.path || '/',
      headers: headers,
      timeout: 30000
    }, function(res) {
      const chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end', function() {
        resolve({
          reqId: task.reqId,
          status: res.statusCode || 502,
          headers: res.headers || {},
          bodyBase64: Buffer.concat(chunks).toString('base64')
        });
      });
    });
    req.on('timeout', function() { req.destroy(new Error('local app timeout')); });
    req.on('error', function(err) {
      resolve({
        reqId: task.reqId,
        status: 502,
        headers: { 'content-type': 'text/plain' },
        bodyBase64: Buffer.from('Bridge could not reach local app at ' + localHost + ':' + localPort + ' (' + err.code + ')').toString('base64')
      });
    });
    if (body.length > 0) req.write(body);
    req.end();
  });
}

async function worker(workerNo) {
  while (!stopping) {
    let poll;
    try {
      poll = await serverRequest('GET', '/api/temp-preview/' + previewId + '/bridge/poll', null, 35000);
    } catch (err) {
      if (stopping) return;
      console.error('[bridge ' + workerNo + '] poll failed, retrying in 1s: ' + err.message);
      await sleep(1000);
      continue;
    }
    if (poll.status === 204) continue;
    if (poll.status === 410) {
      console.log('[bridge] preview expired, shutting down');
      stopping = true;
      process.exit(0);
    }
    if (poll.status === 401) {
      console.error('[bridge] invalid bridge token, shutting down');
      process.exit(1);
    }
    if (poll.status !== 200) {
      console.error('[bridge ' + workerNo + '] poll returned ' + poll.status + ', retrying in 1s');
      await sleep(1000);
      continue;
    }
    let task;
    try { task = JSON.parse(poll.body).task; } catch (e) {
      console.error('[bridge ' + workerNo + '] bad poll response');
      continue;
    }
    if (!task) continue;
    const result = await executeTask(task);
    try {
      const posted = await serverRequest('POST', '/api/temp-preview/' + previewId + '/bridge/result', JSON.stringify(result), 35000);
      if (posted.status === 410) {
        console.log('[bridge] preview expired, shutting down');
        stopping = true;
        process.exit(0);
      }
    } catch (err) {
      console.error('[bridge ' + workerNo + '] result post failed: ' + err.message);
    }
  }
}

console.log('Meldrix localhost bridge connected');
console.log('  preview id : ' + previewId);
console.log('  forwarding : http://' + localHost + ':' + localPort + '  ->  preview subdomain (expires with the preview)');
console.log('  server     : ' + serverRaw);
console.log('Keep this running while the preview is live. Ctrl+C to stop.');
process.on('SIGINT', function() { stopping = true; process.exit(0); });
process.on('SIGTERM', function() { stopping = true; process.exit(0); });
const workers = [];
for (let i = 0; i < 4; i++) workers.push(worker(i + 1));
Promise.all(workers).catch(function(err) {
  console.error('[bridge] fatal: ' + err.message);
  process.exit(1);
});
