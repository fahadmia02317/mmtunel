'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const port = parseInt(process.env.PORT || '3000', 10);
const server = http.createServer(function(req, res) {
  let urlObj;
  try { urlObj = new URL(req.url || '/', 'http://localhost'); } catch (e) {
    res.writeHead(400, { 'content-type': 'text/plain' });
    res.end('bad request');
    return;
  }
  console.log('[demo-localhost] ' + req.method + ' ' + urlObj.pathname + ' from ' + (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown'));
  if (urlObj.pathname === '/api/info') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({
      servedFrom: 'localhost:' + port,
      path: urlObj.pathname,
      query: urlObj.search,
      time: new Date().toISOString(),
      viaBridge: true,
      message: 'This JSON was generated on localhost and carried to you by the Meldrix bridge'
    }, null, 2));
    return;
  }
  if (urlObj.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', app: 'demo-localhost', port: port }));
    return;
  }
  if (urlObj.pathname === '/' || urlObj.pathname === '/index.html') {
    const filePath = path.join(process.cwd(), 'demo-localhost', 'index.html');
    fs.readFile(filePath, function(err, data) {
      if (err) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('index.html missing');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(data);
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found: ' + urlObj.pathname);
});
server.listen(port, '127.0.0.1', function() {
  console.log('demo localhost app listening on http://127.0.0.1:' + port);
});
