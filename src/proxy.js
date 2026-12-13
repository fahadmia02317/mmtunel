'use strict';
const http = require('http');
const https = require('https');
const validate = require('./validate');

function wantsHtml(req) {
  const a = String(req.headers.accept || '');
  return a.indexOf('text/html') !== -1;
}
function escHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function sendPreviewError(req, res, status, title, message) {
  if (wantsHtml(req)) {
    const isExpired = status === 410;
    const isMissing = status === 404;
    let badgeClass = 'badge';
    if (isExpired) badgeClass += ' badge-amber';
    else if (status >= 500) badgeClass += ' badge-red';
    else if (status >= 400) badgeClass += ' badge-red';
    let heading = title;
    if (isExpired) heading = 'This preview has expired';
    else if (isMissing) heading = 'Preview not found';
    let explain = '';
    if (isExpired || isMissing) {
      explain = '<p class="explain">Temporary previews on <code>*.p.meldrixai.xyz</code> live for <b>5 minutes (300 seconds)</b> only. Once that time runs out, the subdomain is deleted automatically and this link stops working. Create a new preview to get a fresh link.</p>';
    }
    const css = [
      '*{box-sizing:border-box;margin:0;padding:0}',
      'body{background:#070b14;background-image:radial-gradient(800px 420px at 50% -80px,rgba(109,106,254,.22),transparent 65%);color:#eef1ff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;min-height:100vh;display:grid;place-items:center;padding:24px;line-height:1.6}',
      '.card{max-width:640px;width:100%;text-align:center;background:#0b101f;border:1px solid #26315c;border-radius:20px;padding:44px 36px;box-shadow:0 30px 80px rgba(0,0,0,.5)}',
      '.logo{width:52px;height:52px;border-radius:14px;background:linear-gradient(92deg,#818cf8,#a78bfa,#22d3ee);display:grid;place-items:center;margin:0 auto 20px;box-shadow:0 10px 28px rgba(109,106,254,.45)}',
      '.logo svg{width:27px;height:27px}',
      '.badge{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;border-radius:999px;padding:6px 14px;color:#c7cbff;background:rgba(109,106,254,.12);border:1px solid rgba(129,140,248,.35)}',
      '.badge-amber{color:#fcd34d;background:rgba(251,191,36,.10);border-color:rgba(251,191,36,.40)}',
      '.badge-red{color:#fca5a5;background:rgba(248,113,113,.10);border-color:rgba(248,113,113,.35)}',
      'h1{font-size:clamp(28px,5vw,40px);letter-spacing:-.02em;line-height:1.15;margin:20px 0 12px}',
      '.msg{color:#c9d2f5;font-size:16px;max-width:480px;margin:0 auto}',
      '.explain{color:#9aa3c0;font-size:14.5px;max-width:500px;margin:18px auto 0;background:#070b14;border:1px solid #1b2340;border-radius:12px;padding:16px 18px}',
      '.explain code{font-family:ui-monospace,Menlo,Consolas,monospace;color:#a5b4fc;font-size:13px}',
      '.explain b{color:#eef1ff}',
      '.actions{display:flex;gap:12px;justify-content:center;flex-wrap:wrap;margin-top:28px}',
      '.btn{display:inline-flex;align-items:center;gap:8px;font-size:14.5px;font-weight:700;border-radius:11px;padding:12px 20px;text-decoration:none}',
      '.btn-primary{background:linear-gradient(92deg,#818cf8,#a78bfa,#22d3ee);color:#fff;box-shadow:0 8px 24px rgba(109,106,254,.35)}',
      '.btn-ghost{background:rgba(148,163,255,.06);border:1px solid #26315c;color:#eef1ff}',
      '.foot{margin-top:26px;font-size:12px;color:#6b7594;font-family:ui-monospace,Menlo,Consolas,monospace}'
    ].join('');
    const logo = '<div class="logo"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z"/></svg></div>';
    const body = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>' + escHtml(title) + ' — Meldrix Temp Preview</title><style>' + css + '</style></head>' +
      '<body><main class="card">' + logo +
      '<span class="' + badgeClass + '">' + status + ' &middot; ' + escHtml(title) + '</span>' +
      '<h1>' + escHtml(heading) + '</h1>' +
      '<p class="msg">' + escHtml(message) + '</p>' +
      explain +
      '<div class="actions">' +
      '<a class="btn btn-primary" href="https://p.meldrixai.xyz">Create a new preview</a>' +
      '<a class="btn btn-ghost" href="https://p.meldrixai.xyz/docs">Read the docs</a>' +
      '</div>' +
      '<p class="foot">Meldrix Temp Preview &middot; *.p.meldrixai.xyz &middot; 300s TTL</p>' +
      '</main></body></html>';
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  } else {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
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
  headers['x-preview-expires-at'] = new Date(preview.expiresAtMs).toISOString();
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
  try {
    await validate.recheckTarget(preview);
  } catch (e) {
    sendPreviewError(req, res, 403, 'Forbidden', 'Target is no longer allowed.');
    return;
  }
  const target = preview.targetUrlObj;
  const lib = target.protocol === 'https:' ? https : http;
  const options = {
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    method: req.method,
    path: req.url || '/',
    headers: buildHeaders(req, preview, false)
  };
  const proxyReq = lib.request(options, function(proxyRes) {
    const headers = Object.assign({}, proxyRes.headers);
    headers['x-preview-subdomain'] = preview.subdomain;
    headers['cache-control'] = 'no-store';
    res.writeHead(proxyRes.statusCode || 502, headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', function(err) {
    if (!res.headersSent) sendPreviewError(req, res, 502, 'Bad Gateway', 'Could not reach the preview target.');
    else res.destroy(err);
  });
  req.pipe(proxyReq);
}

function proxyUpgrade(req, socket, head, preview) {
  const target = preview.targetUrlObj;
  const lib = target.protocol === 'https:' ? https : http;
  const options = {
    protocol: target.protocol,
    hostname: target.hostname,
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
  const headers = Object.assign({}, req.headers);
  headers.host = preview.targetUrlObj.host;
  delete headers.connection;
  delete headers['content-length'];
  const task = {
    reqId: crypto.randomBytes(12).toString('hex'),
    method: req.method,
    path: req.url || '/',
    headers: headers,
    bodyBase64: Buffer.concat(chunks).toString('base64')
  };
  let result;
  try {
    result = await bridge.enqueueAndWait(preview, task, config.bridgeRequestTimeoutMs);
  } catch (err) {
    const status = err.statusCode || 502;
    sendPreviewError(req, res, status, status === 504 ? 'Bridge Timeout' : 'Bridge Error', err.message || 'Localhost bridge failed.');
    return;
  }
  const body = Buffer.from(result.bodyBase64 || '', 'base64');
  const respHeaders = Object.assign({}, result.headers || {});
  delete respHeaders.connection;
  delete respHeaders['transfer-encoding'];
  respHeaders['content-length'] = String(body.length);
  respHeaders['x-preview-via'] = 'localhost-bridge';
  respHeaders['cache-control'] = 'no-store';
  res.writeHead(result.status || 502, respHeaders);
  res.end(body);
}

module.exports = { proxyHttp: proxyHttp, proxyUpgrade: proxyUpgrade, proxyViaBridge: proxyViaBridge, sendPreviewError: sendPreviewError };
