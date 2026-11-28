const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const zlib = require('zlib');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { startProxy, findOpenPorts, isHttps } = require('./proxy');

const SCRIPT = 'http://127.0.0.1:5199/picker.js';
const TAG = `<script src="${SCRIPT}"></script>`;

// A real upstream server and a real proxy in front of it. Each test gets its own pair.
async function setup(t, handler) {
  const upstream = http.createServer(handler);
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const targetPort = upstream.address().port;
  const proxy = await startProxy({ targetPort, scriptUrl: () => SCRIPT, port: 0 });
  const url = `http://127.0.0.1:${proxy.port}`;
  t.after(() => {
    proxy.server.close();
    proxy.server.closeAllConnections();
    upstream.close();
    upstream.closeAllConnections();
  });
  return { upstream, targetPort, proxy, url };
}
const html = (body, headers = {}) => (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
};
const PAGE = '<!doctype html><html><body>hi</body></html>';

test('a page gets the picker added, with the doctype still first', async (t) => {
  const { url } = await setup(t, html(PAGE));
  const body = await (await fetch(url, { headers: { 'Sec-Fetch-Dest': 'document' } })).text();
  assert.ok(body.startsWith('<!doctype html>'));
  assert.ok(body.includes(TAG));
  assert.ok(body.includes('hi'));
});

test('files that are not pages pass through byte for byte', async (t) => {
  const bytes = Buffer.from([0, 1, 2, 255, 254]);
  const { url } = await setup(t, (req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(bytes); });
  const got = Buffer.from(await (await fetch(url, { headers: { 'Sec-Fetch-Dest': 'image' } })).arrayBuffer());
  assert.deepEqual(got, bytes);
});

test('html fetched by page code does not get the picker', async (t) => {
  const { url } = await setup(t, html('<div>fragment</div>'));
  const body = await (await fetch(url, { headers: { 'Sec-Fetch-Dest': 'empty' } })).text();
  assert.equal(body, '<div>fragment</div>');
});

test('headers that would block the picker are removed', async (t) => {
  const { url } = await setup(t, html(PAGE, { 'Content-Security-Policy': "script-src 'self'", 'X-Frame-Options': 'DENY' }));
  const res = await fetch(url, { headers: { 'Sec-Fetch-Dest': 'document' } });
  assert.equal(res.headers.get('content-security-policy'), null);
  assert.equal(res.headers.get('x-frame-options'), null);
});

test('the dev server sees its own address, so origin checks still pass', async (t) => {
  let seen;
  const { url, targetPort } = await setup(t, (req, res) => { seen = req.headers; res.end('ok'); });
  await fetch(`${url}/save`, { method: 'POST', body: 'x', headers: { Origin: url, Referer: `${url}/page` } });
  assert.equal(seen.host, `localhost:${targetPort}`);
  assert.equal(seen.origin, `http://localhost:${targetPort}`);
  assert.equal(seen.referer, `http://localhost:${targetPort}/page`);
});

test('compressed pages are avoided, and passed through untouched if sent anyway', async (t) => {
  let asked;
  const gz = zlib.gzipSync(PAGE);
  const { url } = await setup(t, (req, res) => {
    asked = req.headers['accept-encoding'];
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
    res.end(gz);
  });
  const body = await (await fetch(url, { headers: { 'Sec-Fetch-Dest': 'document' } })).text();
  assert.equal(asked, 'identity');
  assert.equal(body, PAGE);
});

test('a redirect to the dev server stays on the picker address', async (t) => {
  let targetPort;
  const ctx = await setup(t, (req, res) => { res.writeHead(307, { Location: `http://localhost:${targetPort}/next` }); res.end(); });
  targetPort = ctx.targetPort;
  const res = await fetch(ctx.url, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), `http://127.0.0.1:${ctx.proxy.port}/next`);
});

test('a relative redirect is left alone', async (t) => {
  const { url } = await setup(t, (req, res) => { res.writeHead(307, { Location: '/next' }); res.end(); });
  assert.equal((await fetch(url, { redirect: 'manual' })).headers.get('location'), '/next');
});

test('post bodies reach the dev server', async (t) => {
  let got = '';
  const { url } = await setup(t, (req, res) => { req.on('data', (c) => (got += c)); req.on('end', () => res.end('ok')); });
  await fetch(url, { method: 'POST', body: 'payload' });
  assert.equal(got, 'payload');
});

test('live reload websockets pass through both ways', async (t) => {
  let seenOrigin;
  const { upstream, url, proxy, targetPort } = await setup(t, (req, res) => res.end());
  upstream.on('upgrade', (req, socket) => {
    seenOrigin = req.headers.origin;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d) => socket.write(d));
    socket.on('end', () => socket.end());
  });
  const reply = await new Promise((resolve, reject) => {
    const c = net.connect(proxy.port, '127.0.0.1', () => {
      c.write(`GET /_next/webpack-hmr HTTP/1.1\r\nHost: 127.0.0.1:${proxy.port}\r\nOrigin: ${url}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
    });
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (buf.includes('\r\n\r\n') && !buf.includes('ping')) c.write('ping');
      if (buf.endsWith('ping')) { c.destroy(); resolve(buf); }
    });
    c.on('error', reject);
  });
  assert.match(reply, /101 Switching/);
  assert.equal(seenOrigin, `http://localhost:${targetPort}`);
});

test('closing the page frees the live reload connection, even if the dev server stays quiet', async (t) => {
  const devSockets = [];
  const { upstream, proxy } = await setup(t, (req, res) => res.end());
  upstream.on('upgrade', (req, socket) => {
    devSockets.push(socket);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  });
  t.after(() => devSockets.forEach((s) => s.destroy()));
  const c = net.connect(proxy.port, '127.0.0.1');
  c.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${proxy.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
  await new Promise((r) => c.once('data', r));
  c.destroy();
  const connections = () => new Promise((r) => proxy.server.getConnections((_, n) => r(n)));
  for (let i = 0; i < 20 && (await connections()) > 0; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await connections(), 0);
});

test('a foreign Host header is refused', async (t) => {
  const { proxy } = await setup(t, (req, res) => res.end('secret'));
  const status = await new Promise((resolve) => {
    http.get({ port: proxy.port, host: '127.0.0.1', headers: { Host: 'evil.com' } }, (r) => { r.resume(); resolve(r.statusCode); });
  });
  assert.equal(status, 403);
});

test('a stopped dev server gives a clear 502 page', async (t) => {
  const { upstream, url } = await setup(t, (req, res) => res.end());
  upstream.close();
  upstream.closeAllConnections();
  const res = await fetch(url);
  assert.equal(res.status, 502);
  assert.match(await res.text(), /dev server/i);
});

test('if the wanted port is taken, another one is used', async (t) => {
  const blocker = http.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const wanted = blocker.address().port;
  const proxy = await startProxy({ targetPort: 1, scriptUrl: () => SCRIPT, port: wanted });
  t.after(() => { blocker.close(); proxy.server.close(); });
  assert.notEqual(proxy.port, wanted);
});

test('findOpenPorts lists only ports something is listening on', async (t) => {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const open = s.address().port;
  const c = net.createServer();
  await new Promise((r) => c.listen(0, '127.0.0.1', r));
  const closed = c.address().port;
  await new Promise((r) => c.close(r));
  t.after(() => s.close());
  assert.deepEqual(await findOpenPorts([closed, open]), [open]);
});

// Test-only self-signed certificate, like the ones dev servers make for themselves.
const CERT = { key: fs.readFileSync(path.join(__dirname, 'fixtures/localhost-key.pem')), cert: fs.readFileSync(path.join(__dirname, 'fixtures/localhost-cert.pem')) };

test('an https dev server with a self-signed certificate still gets the picker', async (t) => {
  const upstream = https.createServer(CERT, html(PAGE));
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const proxy = await startProxy({ targetPort: upstream.address().port, scriptUrl: () => SCRIPT, port: 0, secure: true });
  t.after(() => { proxy.server.close(); upstream.close(); upstream.closeAllConnections(); });
  const body = await (await fetch(`http://127.0.0.1:${proxy.port}`, { headers: { 'Sec-Fetch-Dest': 'document' } })).text();
  assert.ok(body.includes(TAG));
});

test('isHttps tells an https dev server from a plain one', async (t) => {
  const secure = https.createServer(CERT, (req, res) => res.end());
  const plain = http.createServer((req, res) => res.end());
  await new Promise((r) => secure.listen(0, '127.0.0.1', r));
  await new Promise((r) => plain.listen(0, '127.0.0.1', r));
  t.after(() => { secure.close(); plain.close(); secure.closeAllConnections(); plain.closeAllConnections(); });
  assert.equal(await isHttps(secure.address().port), true);
  assert.equal(await isHttps(plain.address().port), false);
});

test('the script address is read for each page, so a port change reaches new pages', async (t) => {
  let scriptPort = 5199;
  const upstream = http.createServer(html(PAGE));
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const proxy = await startProxy({ targetPort: upstream.address().port, scriptUrl: () => `http://127.0.0.1:${scriptPort}/picker.js`, port: 0 });
  t.after(() => { proxy.server.close(); upstream.close(); upstream.closeAllConnections(); });
  scriptPort = 5203;
  const body = await (await fetch(`http://127.0.0.1:${proxy.port}`, { headers: { 'Sec-Fetch-Dest': 'document' } })).text();
  assert.ok(body.includes('127.0.0.1:5203/picker.js'));
});

test('a request from another website is refused before it reaches the dev server', async (t) => {
  let hits = 0;
  const { url } = await setup(t, (req, res) => { hits++; res.end('ok'); });
  const res = await fetch(url + '/api/delete', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: 'x' });
  assert.equal(res.status, 403);
  assert.equal(hits, 0);
});

test('a websocket from another website is refused, so live reload cannot be read cross-site', async (t) => {
  let upgrades = 0;
  const { upstream, proxy } = await setup(t, (req, res) => res.end());
  upstream.on('upgrade', (req, socket) => { upgrades++; socket.destroy(); });
  const reply = await new Promise((resolve) => {
    const s = net.connect(proxy.port, '127.0.0.1', () => s.write('GET /_next/webpack-hmr HTTP/1.1\r\nHost: localhost:' + proxy.port + '\r\nOrigin: https://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'));
    let data = '';
    s.on('data', (d) => (data += d));
    s.on('close', () => resolve(data));
  });
  assert.equal(reply, '');
  assert.equal(upgrades, 0);
});

test('a referer from another website is passed on as it is, not dressed up as the dev server', async (t) => {
  let seen;
  const { url } = await setup(t, (req, res) => { seen = req.headers.referer; res.end(); });
  await fetch(url + '/page', { headers: { Referer: 'https://evil.example/attack' } });
  assert.equal(seen, 'https://evil.example/attack');
});
