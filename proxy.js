// Sits between the browser and the dev server and adds the picker to each page,
// so no project has to be edited. No vscode import, so proxy.test.js runs under plain node.
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const { isAllowedHost, isAllowedOrigin } = require('./core');

const BLOCKING_HEADERS = ['content-security-policy', 'content-security-policy-report-only', 'x-frame-options'];
const TARGET_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isPage(req, upstream) {
  const dest = req.headers['sec-fetch-dest'];
  return (
    req.method === 'GET' &&
    (!dest || dest === 'document' || dest === 'iframe') &&
    /^text\/html/i.test(upstream.headers['content-type'] || '') &&
    !upstream.headers['content-encoding'] &&
    upstream.statusCode !== 204 &&
    upstream.statusCode !== 304
  );
}

// The dev server must see its own address, or Next.js rejects Server Actions as cross-site.
// Only this machine's pages are rewritten: a foreign origin is refused before this (see `foreign`), and a foreign referer passes as it is.
function toTargetHeaders(headers, targetOrigin) {
  const out = { ...headers, host: new URL(targetOrigin).host, 'accept-encoding': 'identity' };
  if (out.origin) out.origin = targetOrigin;
  if (out.referer) {
    try {
      const r = new URL(out.referer);
      if (isAllowedOrigin(r.origin)) out.referer = targetOrigin + r.pathname + r.search;
    } catch {
      delete out.referer;
    }
  }
  return out;
}

// Any website the user visits can send requests to this port. Passing them on as if from the dev server's own address
// would switch off its cross-site checks (Next.js live reload, Server Actions), so they are refused.
const foreign = (origin) => origin !== undefined && !isAllowedOrigin(origin);

function rewriteLocation(location, targetPort, proxyHost) {
  try {
    const u = new URL(location);
    if (TARGET_HOSTS.has(u.hostname) && Number(u.port) === targetPort) return `http://${proxyHost}${u.pathname}${u.search}${u.hash}`;
  } catch {
    // Relative, so it already stays on this address.
  }
  return location;
}

// scriptUrl is a function: the extension's port can change while the proxy runs.
// Dev certificates are self-signed, so an https dev server is used without checking its certificate.
function startProxy({ targetPort, scriptUrl, port, secure = false }) {
  const targetOrigin = `${secure ? 'https' : 'http'}://localhost:${targetPort}`;
  const tlsOptions = secure ? { rejectUnauthorized: false } : {};

  const server = http.createServer((req, res) => {
    if (!isAllowedHost(req.headers.host) || foreign(req.headers.origin)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    const out = (secure ? https : http).request(
      { host: 'localhost', port: targetPort, method: req.method, path: req.url, headers: toTargetHeaders(req.headers, targetOrigin), ...tlsOptions },
      (upstream) => {
        const headers = { ...upstream.headers };
        for (const h of BLOCKING_HEADERS) delete headers[h];
        if (headers.location) headers.location = rewriteLocation(headers.location, targetPort, req.headers.host);
        const inject = isPage(req, upstream);
        if (inject) delete headers['content-length'];
        res.writeHead(upstream.statusCode, upstream.statusMessage, headers);
        // Appended at the end so streamed pages keep streaming and the doctype stays first.
        upstream.pipe(res, { end: !inject });
        if (inject) upstream.on('end', () => res.end(`<script src="${scriptUrl()}"></script>`));
        upstream.on('error', () => res.destroy());
      },
    );
    out.on('error', () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Element to Claude: no dev server is answering on port ${targetPort}. Start it, then refresh.`);
    });
    res.on('close', () => out.destroy());
    req.pipe(out);
  });

  server.on('upgrade', (req, socket, head) => {
    if (!isAllowedHost(req.headers.host) || foreign(req.headers.origin)) return socket.destroy();
    const headers = toTargetHeaders(req.headers, targetOrigin);
    delete headers['accept-encoding'];
    const lines = Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}: ${x}`));
    const upstream = (secure ? tls : net).connect({ host: 'localhost', port: targetPort, ...tlsOptions }, () => {
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    // Upgraded sockets are half-open by default, so a page closing wouldn't free them without this.
    socket.on('end', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
  });

  return new Promise((resolve, reject) => {
    const listening = () => resolve({ server, port: server.address().port });
    server.once('error', (err) => {
      if (err.code !== 'EADDRINUSE' || !port) return reject(err);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', listening);
    });
    server.listen(port, '127.0.0.1', listening);
  });
}

function isOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: 'localhost', port, timeout: 300 });
    const done = (result) => {
      s.destroy();
      resolve(result);
    };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.once('timeout', () => done(false));
  });
}

// A TLS handshake only completes against an https server; a plain one answers garbage or hangs up.
function isHttps(port) {
  return new Promise((resolve) => {
    const s = tls.connect({ host: 'localhost', port, rejectUnauthorized: false, timeout: 500 });
    const done = (result) => {
      s.destroy();
      resolve(result);
    };
    s.once('secureConnect', () => done(true));
    s.once('error', () => done(false));
    s.once('timeout', () => done(false));
  });
}

async function findOpenPorts(ports) {
  const open = await Promise.all(ports.map(isOpen));
  return ports.filter((_, i) => open[i]);
}

module.exports = { startProxy, findOpenPorts, isHttps };
