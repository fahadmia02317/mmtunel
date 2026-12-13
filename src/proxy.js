'use strict';
const http = require('http');
const https = require('https');
const validate = require('./validate');

function wantsHtml(req) {
  const a = String(req.headers.accept || '');
  return a.indexOf('text/html') !== -1;
}
function sendPreviewError(req, res, status, title, message) {
  if (wantsHtml(req)) {
    const body = '<!doctype html><html><head><meta charset="utf-8"><title>' + title + '</title></head>' +
      '<body style="font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px">' +
      '<h1>' + title + '</h1><p>' + message + '</p>' +
      '<p style="color:#666">Meldrix temporary preview. Previews last 5 minutes.</p></body></html>';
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
  res.writeHead(result.status || 502, respHeaders);
  res.end(body);
}

module.exports = { proxyHttp: proxyHttp, proxyUpgrade: proxyUpgrade, proxyViaBridge: proxyViaBridge, sendPreviewError: sendPreviewError };
