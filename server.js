// The extension's own HTTP endpoint that pages send picks to. No vscode import, so server.test.js runs under plain node.
const { isAllowedOrigin, isAllowedHost, parsePick, chooseTarget, cleanLogLine } = require('./core');

const MAX_BODY = 256 * 1024;

// run(kind, pick) does the editor work for a 'pick' or 'open'; ownPort() is this window's port right now.
function createHandler({ pickerJs, ports, ownPort, lastFocused, log, run, onError }) {
  let queue = Promise.resolve();

  return function handle(req, res) {
    const origin = req.headers.origin;
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, {
        'Content-Type': type,
        ...(isAllowedOrigin(origin) ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' } : {}),
      });
      res.end(body);
    };

    if (!isAllowedHost(req.headers.host)) return send(403, '{"error":"bad host"}');
    if (req.method === 'GET' && req.url.split('?')[0] === '/picker.js') {
      return send(200, pickerJs, 'text/javascript; charset=utf-8');
    }
    // Checked before reading the body, so no other site's request ever reaches the editor.
    if (!isAllowedOrigin(origin)) return send(403, '{"error":"bad origin"}');
    if (req.method === 'OPTIONS') return send(204, '');
    if (req.method === 'GET' && req.url === '/status') {
      return send(200, JSON.stringify({ focusedAt: lastFocused() }));
    }
    if (req.method === 'GET' && req.url === '/target') {
      const probe = (p) =>
        fetch(`http://127.0.0.1:${p}/status`, { headers: { Origin: 'http://localhost' }, signal: AbortSignal.timeout(300) })
          .then((r) => r.json())
          .then((s) => s.focusedAt);
      chooseTarget(ownPort(), lastFocused(), ports, probe).then((target) => send(200, JSON.stringify({ port: target })));
      return;
    }
    if (req.method !== 'POST' || !['/pick', '/open', '/log'].includes(req.url)) return send(404, '{"error":"not found"}');

    let body = '';
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return;
      body += chunk;
      if (body.length > MAX_BODY) {
        tooBig = true;
        body = '';
      }
    });
    req.on('end', () => {
      if (tooBig) return send(413, '{"error":"too large"}');
      if (req.url === '/log') {
        log(`${origin} ${cleanLogLine(body)}`);
        return send(200, '{"ok":true}');
      }
      let pick;
      try {
        pick = parsePick(JSON.parse(body));
      } catch {
        return send(400, '{"error":"invalid pick"}');
      }
      // One at a time: each mention needs the active editor to itself.
      queue = queue.then(() => run(req.url === '/open' ? 'open' : 'pick', pick)).then(
        () => send(200, '{"ok":true}'),
        (err) => {
          onError(err);
          send(500, JSON.stringify({ error: err.message }));
        },
      );
    });
  };
}

module.exports = { createHandler };
