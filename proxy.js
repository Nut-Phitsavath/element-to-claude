// Sits between the browser and the dev server and adds the picker to each page,
// so no project has to be edited. No vscode import, so proxy.test.js runs under plain node.
const http = require('http');
const net = require('net');
const { isAllowedHost } = require('./core');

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
function toTargetHeaders(headers, targetOrigin) {
  const out = { ...headers, host: new URL(targetOrigin).host, 'accept-encoding': 'identity' };
  if (out.origin) out.origin = targetOrigin;
  if (out.referer) {
    try {
      const r = new URL(out.referer);
      out.referer = targetOrigin + r.pathname + r.search;
    } catch {
      delete out.referer;
    }
  }
  return out;
}

function rewriteLocation(location, targetPort, proxyHost) {
  try {
    const u = new URL(location);
    if (TARGET_HOSTS.has(u.hostname) && Number(u.port) === targetPort) return `http://${proxyHost}${u.pathname}${u.search}${u.hash}`;
  } catch {
    // Relative, so it already stays on this address.
  }
  return location;
}

function startProxy({ targetPort, scriptUrl, port }) {
  const targetOrigin = `http://localhost:${targetPort}`;
  const tag = `<script src="${scriptUrl}"></script>`;

  const server = http.createServer((req, res) => {
    if (!isAllowedHost(req.headers.host)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    const out = http.request(
      { host: 'localhost', port: targetPort, method: req.method, path: req.url, headers: toTargetHeaders(req.headers, targetOrigin) },
      (upstream) => {
        const headers = { ...upstream.headers };
        for (const h of BLOCKING_HEADERS) delete headers[h];
        if (headers.location) headers.location = rewriteLocation(headers.location, targetPort, req.headers.host);
        const inject = isPage(req, upstream);
        if (inject) delete headers['content-length'];
        res.writeHead(upstream.statusCode, upstream.statusMessage, headers);
        // Appended at the end so streamed pages keep streaming and the doctype stays first.
        upstream.pipe(res, { end: !inject });
        if (inject) upstream.on('end', () => res.end(tag));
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
    if (!isAllowedHost(req.headers.host)) return socket.destroy();
    const headers = toTargetHeaders(req.headers, targetOrigin);
    delete headers['accept-encoding'];
    const lines = Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}: ${x}`));
    const upstream = net.connect({ host: 'localhost', port: targetPort }, () => {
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

async function findOpenPorts(ports) {
  const open = await Promise.all(ports.map(isOpen));
  return ports.filter((_, i) => open[i]);
}

module.exports = { startProxy, findOpenPorts };
