'use strict';
const http = require('http');
const https = require('https');
const validate = require('./validate');
const config = require('./config');

function wantsHtml(req) {
  const a = String(req.headers.accept || '');
  return a.indexOf('text/html') !== -1;
}
function applyNoCacheHeaders(headers) {
  headers['cache-control'] = 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0';
  headers['cdn-cache-control'] = 'no-store';
  headers['vercel-cdn-cache-control'] = 'no-store';
  headers['pragma'] = 'no-cache';
  headers['expires'] = '0';
  delete headers.etag;
  delete headers.ETag;
  delete headers['last-modified'];
  delete headers['Last-Modified'];
  return headers;
}
function escHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function sendPreviewError(req, res, status, title, message) {
  if (wantsHtml(req)) {
    const isExpired = status === 410;
    const isMissing = status === 404;
    const badgeClass = 'badge';
    let heading = title;
    if (isExpired) heading = 'This preview has expired';
    else if (isMissing) heading = 'Preview not found';
    let explain = '';
    if (isExpired || isMissing) {
      const ttlText = config.unlimitedTtl
        ? 'This server allows unlimited previews with no automatic expiry.'
        : 'This server uses a default lifetime of <b>' + config.defaultTtlSeconds + ' seconds</b> (minimum ' + config.minTtlSeconds + 's, maximum ' + config.maxTtlSeconds + 's).';
      explain = '<p class="explain">Temporary previews on <code>*.' + escHtml(config.baseDomain) + '</code> are short-lived. ' + ttlText + ' Once a timed preview expires, the subdomain is deleted automatically and this link stops working. Create a new preview to get a fresh link.</p>';
    }
    const css = [
      '*{box-sizing:border-box;margin:0;padding:0}',
      'body{background:#090a0d;color:#ededef;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;min-height:100vh;display:grid;place-items:center;padding:24px;line-height:1.6}',
      '.card{max-width:640px;width:100%;text-align:center;background:#111318;border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:44px 36px}',
      '.logo{width:40px;height:40px;border-radius:8px;background:#111318;border:1px solid rgba(255,255,255,0.14);display:grid;place-items:center;margin:0 auto 20px}',
      '.logo svg{width:20px;height:20px}',
      '.badge{display:inline-block;font-family:"JetBrains Mono","Fira Code",ui-monospace,Menlo,Consolas,monospace;font-size:11px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;border-radius:999px;padding:5px 12px;color:#8a8f98;background:#111318;border:1px solid rgba(255,255,255,0.08)}',
      'h1{font-size:clamp(26px,5vw,36px);letter-spacing:-.03em;line-height:1.15;font-weight:650;margin:20px 0 12px}',
      '.msg{color:#8a8f98;font-size:15px;max-width:480px;margin:0 auto}',
      '.explain{color:#8a8f98;font-size:14px;max-width:500px;margin:18px auto 0;background:#090a0d;border:1px solid rgba(255,255,255,0.08);border-radius:8px;padding:16px 18px;text-align:left}',
      '.explain code{font-family:"JetBrains Mono","Fira Code",ui-monospace,Menlo,Consolas,monospace;color:#9db4d8;font-size:12.5px}',
      '.explain b{color:#ededef}',
      '.actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:28px}',
      '.btn{display:inline-flex;align-items:center;gap:7px;font-size:13.5px;font-weight:600;border-radius:8px;padding:10px 16px;text-decoration:none}',
      '.btn-primary{background:#3b82f6;color:#fff}',
      '.btn-primary:hover{background:#2f6fe0}',
      '.btn-ghost{background:#111318;border:1px solid rgba(255,255,255,0.08);color:#ededef}',
      '.btn-ghost:hover{background:#161920}',
      '.foot{margin-top:26px;font-size:11.5px;color:#5c606a;font-family:"JetBrains Mono","Fira Code",ui-monospace,Menlo,Consolas,monospace}'
    ].join('');
    const logo = '<div class="logo"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 18V6l7 8 7-8v12"/></svg></div>';
    const body = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>' + escHtml(title) + ' — Meldrix Temp Preview</title><link rel="icon" href="/logo.svg" type="image/svg+xml"><style>' + css + '</style></head>' +
      '<body><main class="card">' + logo +
      '<span class="' + badgeClass + '">' + status + ' &middot; ' + escHtml(title) + '</span>' +
      '<h1>' + escHtml(heading) + '</h1>' +
      '<p class="msg">' + escHtml(message) + '</p>' +
      explain +
      '<div class="actions">' +
      '<a class="btn btn-primary" href="https://' + escHtml(config.baseDomain) + '">Create a new preview</a>' +
      '<a class="btn btn-ghost" href="https://' + escHtml(config.baseDomain) + '/docs">Read the docs</a>' +
      '</div>' +
      '<p class="foot">Meldrix Temp Preview &middot; *.' + escHtml(config.baseDomain) + ' &middot; default ' + config.defaultTtlSeconds + 's TTL</p>' +
      '</main></body></html>';
    res.writeHead(status, applyNoCacheHeaders({ 'content-type': 'text/html; charset=utf-8' }));
    res.end(body);
  } else {
    res.writeHead(status, applyNoCacheHeaders({ 'content-type': 'application/json' }));
    res.end(JSON.stringify({ error: title, message: message }));
  }
}

function buildHeaders(req, preview, isUpgrade) {
  const headers = Object.assign({}, req.headers);
  headers.host = preview.targetUrlObj.host;
  headers['x-forwarded-host'] = req.headers.host || '';
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'http';
  const remote = (req.socket && req.socket.remoteAddress) || '';
  const prior = req.headers['x-forwarded-for'];
  headers['x-forwarded-for'] = prior ? prior + ', ' + remote : remote;
  headers['x-preview-subdomain'] = preview.subdomain;
  if (preview.expiresAtMs !== null) headers['x-preview-expires-at'] = new Date(preview.expiresAtMs).toISOString();
  delete headers['proxy-connection'];
  if (!isUpgrade) {
    delete headers.connection;
    delete headers['keep-alive'];
    delete headers.te;
    delete headers.trailer;
    delete headers['transfer-encoding'];
    delete headers.upgrade;
  }
  return headers;
}

async function proxyHttp(req, res, preview) {
  let pinnedIp;
  try {
    pinnedIp = await validate.resolveForConnection(preview.hostname);
  } catch (e) {
    sendPreviewError(req, res, 403, 'Forbidden', 'Target is no longer allowed.');
    return;
  }
  const target = preview.targetUrlObj;
  const lib = target.protocol === 'https:' ? https : http;
  const options = {
    protocol: target.protocol,
    hostname: pinnedIp || target.hostname,
    servername: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    method: req.method,
    path: req.url || '/',
    headers: buildHeaders(req, preview, false)
  };
  const proxyReq = lib.request(options, async function(proxyRes) {
    if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
      let destination;
      try { destination = new URL(proxyRes.headers.location, target).toString(); }
      catch (e) { destination = null; }
      let allowed = false;
      if (destination) {
        try { await validate.validateTargetUrl(destination); allowed = true; } catch (e) { allowed = false; }
      }
      if (!allowed) {
        proxyRes.resume();
        sendPreviewError(req, res, 403, 'Forbidden', 'Redirect destination is not allowed.');
        return;
      }
    }
    const headers = Object.assign({}, proxyRes.headers);
    headers['x-preview-subdomain'] = preview.subdomain;
    applyNoCacheHeaders(headers);
    res.writeHead(proxyRes.statusCode || 502, headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', function(err) {
    if (!res.headersSent) sendPreviewError(req, res, 502, 'Bad Gateway', 'Could not reach the preview target.');
    else res.destroy(err);
  });
  req.pipe(proxyReq);
}

async function proxyUpgrade(req, socket, head, preview) {
  let pinnedIp;
  try { pinnedIp = await validate.resolveForConnection(preview.hostname); }
  catch (e) { socket.destroy(); return; }
  const target = preview.targetUrlObj;
  const lib = target.protocol === 'https:' ? https : http;
  const options = {
    protocol: target.protocol,
    hostname: pinnedIp || target.hostname,
    servername: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    method: req.method,
    path: req.url || '/',
    headers: buildHeaders(req, preview, true)
  };
  const proxyReq = lib.request(options);
  proxyReq.on('upgrade', function(proxyRes, proxySocket, proxyHead) {
    let lines = 'HTTP/1.1 101 Switching Protocols\r\n';
    const raw = proxyRes.rawHeaders || [];
    for (let i = 0; i < raw.length; i += 2) lines += raw[i] + ': ' + raw[i + 1] + '\r\n';
    lines += '\r\n';
    socket.write(lines);
    if (proxyHead && proxyHead.length) proxySocket.unshift(proxyHead);
    proxySocket.pipe(socket);
    socket.pipe(proxySocket);
    proxySocket.on('error', function(){ socket.destroy(); });
    socket.on('error', function(){ proxySocket.destroy(); });
  });
  proxyReq.on('response', function(proxyRes) {
    let lines = 'HTTP/1.1 ' + proxyRes.statusCode + ' ' + (proxyRes.statusMessage || '') + '\r\n';
    const raw = proxyRes.rawHeaders || [];
    for (let i = 0; i < raw.length; i += 2) lines += raw[i] + ': ' + raw[i + 1] + '\r\n';
    lines += '\r\n';
    socket.write(lines);
    proxyRes.pipe(socket);
  });
  proxyReq.on('error', function(){ socket.destroy(); });
  if (head && head.length) proxyReq.write(head);
  proxyReq.end();
}


// A visitor request streams when it asks for Server-Sent Events, or when it
// is an OpenAI-style JSON API call with "stream": true (LM Studio, Ollama,
// vLLM, llama.cpp ...). Everything else keeps the original buffered path.
function wantsBridgeStream(req, bodyBuffer) {
  const accept = String(req.headers.accept || '').toLowerCase();
  if (accept.indexOf('text/event-stream') !== -1) return true;
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (contentType.indexOf('application/json') === -1 || !bodyBuffer.length) return false;
  try {
    const parsed = JSON.parse(bodyBuffer.toString('utf8'));
    return Boolean(parsed) && typeof parsed === 'object' && parsed.stream === true;
  } catch (e) {
    return false;
  }
}

const HOP_BY_HOP = ['connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-connection', 'content-length'];
function bridgeResponseHeaders(rawHeaders, streaming) {
  const out = {};
  for (const name of Object.keys(rawHeaders || {})) {
    const lower = String(name).toLowerCase();
    if (HOP_BY_HOP.indexOf(lower) !== -1) continue;
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(lower)) continue;
    const value = rawHeaders[name];
    if (Array.isArray(value)) out[lower] = value.map(function(v) { return String(v); });
    else if (value !== undefined && value !== null) out[lower] = String(value);
  }
  out['x-preview-via'] = 'localhost-bridge';
  if (streaming) {
    // Tell every proxy in front of us (nginx, CDNs) not to buffer the stream.
    out['x-accel-buffering'] = 'no';
  }
  applyNoCacheHeaders(out);
  return out;
}
function bridgeStatus(status) {
  const n = Number(status);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : 502;
}

async function proxyViaBridge(req, res, preview) {
  const bridge = require('./bridge');
  const config = require('./config');
  const crypto = require('crypto');
  if (!bridge.isOnline(preview)) {
    sendPreviewError(req, res, 502, 'Bridge Offline', 'The localhost bridge is not connected. Start the bridge client on your machine, then reload.');
    return;
  }
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  await new Promise(function(resolve) {
    req.on('data', function(chunk) {
      size += chunk.length;
      if (size > config.bridgeMaxBodyBytes) { tooLarge = true; return; }
      chunks.push(chunk);
    });
    req.on('end', resolve);
    req.on('error', resolve);
  });
  if (tooLarge) {
    sendPreviewError(req, res, 413, 'Payload Too Large', 'Request body exceeds the localhost bridge limit.');
    return;
  }
  const bodyBuffer = Buffer.concat(chunks);
  const headers = Object.assign({}, req.headers);
  headers.host = preview.targetUrlObj.host;
  // The body is re-framed by the bridge: forwarding the visitor's
  // transfer-encoding alongside a fresh content-length makes local servers
  // reject the request with 400.
  for (const name of HOP_BY_HOP) delete headers[name];
  const streaming = wantsBridgeStream(req, bodyBuffer);
  const task = {
    reqId: crypto.randomBytes(12).toString('hex'),
    method: req.method,
    path: req.url || '/',
    headers: headers,
    bodyBase64: bodyBuffer.toString('base64')
  };
  if (!streaming) {
    let result;
    try {
      result = await bridge.enqueueAndWait(preview, task, config.bridgeRequestTimeoutMs);
    } catch (err) {
      const status = err.statusCode || 502;
      sendPreviewError(req, res, status, status === 504 ? 'Bridge Timeout' : 'Bridge Error', err.message || 'Localhost bridge failed.');
      return;
    }
    const body = Buffer.from(result.bodyBase64 || '', 'base64');
    const respHeaders = bridgeResponseHeaders(result.headers, false);
    respHeaders['content-length'] = String(body.length);
    res.writeHead(bridgeStatus(result.status), respHeaders);
    res.end(body);
    return;
  }

  // Streaming: headers go out the moment the local app sends them, then each
  // chunk is written and flushed as it arrives. Idle timeout only (reset per
  // chunk in bridge.js); total streamed bytes stay capped.
  task.stream = true;
  await new Promise(function(resolve) {
    let headSent = false;
    let finished = false;
    let streamedBytes = 0;
    let cancel = function() {};
    function finish() {
      if (finished) return;
      finished = true;
      resolve();
    }
    const handlers = {
      onHead: function(status, rawHeaders) {
        if (finished || headSent) return;
        headSent = true;
        if (res.socket && res.socket.setNoDelay) res.socket.setNoDelay(true);
        res.writeHead(bridgeStatus(status), bridgeResponseHeaders(rawHeaders, true));
        if (res.flushHeaders) res.flushHeaders();
      },
      onChunk: function(buf) {
        if (finished || !headSent) return false;
        streamedBytes += buf.length;
        if (streamedBytes > config.bridgeMaxBodyBytes) {
          // Same byte ceiling as buffered bridge responses. Headers are long
          // gone, so the only honest signal left is to cut the stream.
          res.destroy(new Error('bridge stream exceeded BRIDGE_MAX_BODY_BYTES'));
          finish();
          return false;
        }
        let flushed;
        try { flushed = res.write(buf); } catch (e) { finish(); return false; }
        if (flushed) return true;
        // Slow visitor: hold the bridge frames until the socket drains
        // instead of buffering a whole model reply in memory.
        return new Promise(function(drained) {
          function done(ok) {
            res.removeListener('drain', onDrain);
            res.removeListener('close', onClose);
            drained(ok && !finished);
          }
          function onDrain() { done(true); }
          function onClose() { done(false); }
          res.once('drain', onDrain);
          res.once('close', onClose);
        });
      },
      onEnd: function() {
        if (finished) return;
        if (headSent) res.end();
        else sendPreviewError(req, res, 502, 'Bridge Error', 'Localhost bridge stream ended before any response.');
        finish();
      },
      onFailure: function(status, message) {
        if (finished) return;
        if (!headSent && !res.headersSent) {
          sendPreviewError(req, res, status, status === 504 ? 'Bridge Timeout' : 'Bridge Error', message);
        } else {
          res.destroy(new Error(message));
        }
        finish();
      }
    };
    cancel = bridge.enqueueStream(preview, task, config.bridgeStreamIdleTimeoutMs, handlers);
    res.on('close', function() {
      // Visitor went away mid-stream: drop the pending entry so the next
      // bridge frame is refused and the bridge stops the local request.
      if (!finished) { cancel(); finish(); }
    });
  });
}

module.exports = { proxyHttp: proxyHttp, proxyUpgrade: proxyUpgrade, proxyViaBridge: proxyViaBridge, sendPreviewError: sendPreviewError };
