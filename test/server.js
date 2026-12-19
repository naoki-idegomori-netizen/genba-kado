// 手元テスト用サーバー：web/ を配り、/api で偽のGAS（Code.gs）を動かす
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createGas } = require('./fake-gas');

function start(port = 8787) {
  const g = createGas({ ownerEmail: 'boss@example.com' });
  g.ctx.setup();
  const web = path.join(__dirname, '..', 'web');
  const out = path.join(__dirname, 'out');
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/api' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const r = g.ctx.doPost({ postData: { contents: body } }).getContent();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(r);
      });
      return;
    }
    if (url === '/config.js') {
      res.writeHead(200, { 'Content-Type': types['.js'] });
      return res.end("window.APP_CONFIG = { API_URL: '/api' };");
    }
    const base = url.startsWith('/out/') ? out : web;
    const rel = url.startsWith('/out/') ? url.slice(5) : (url === '/' ? 'index.html' : url.slice(1));
    const file = path.join(base, rel);
    if (!file.startsWith(base) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, () => resolve({ server, g, url: 'http://localhost:' + port })));
}

module.exports = { start };
if (require.main === module) start().then((s) => console.log('テストサーバー：' + s.url));
