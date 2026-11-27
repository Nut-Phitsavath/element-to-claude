const vscode = require('vscode');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isAllowedOrigin, isAllowedHost, parsePick, renderSnapshot, pickFileName, chooseTarget, cleanLogLine, findComponent, isProjectSource } = require('./core');
const { startProxy, findOpenPorts } = require('./proxy');
const { parseFrame, findSourceMap, originalPosition, sourcePath, matchWorkspaceFile } = require('./sourcemap');

const BASE_PORT = 5199;
const PORT_COUNT = 10;
const MAX_BODY = 256 * 1024;
const PICKS_DIR = '.element-picks';
const PORTS = Array.from({ length: PORT_COUNT }, (_, i) => BASE_PORT + i);
const PICKER_JS = fs.readFileSync(path.join(__dirname, 'picker.js'));

let server = null;
let port = null;
let focusedAt = 0;
let log = { appendLine() {} };
let queue = Promise.resolve();

async function locate(components) {
  if (!components.length) return null;
  const uris = await vscode.workspace.findFiles('**/*.{tsx,jsx,js}', '**/node_modules/**');
  const files = await Promise.all(uris.filter((uri) => isProjectSource(vscode.workspace.asRelativePath(uri.fsPath))).map(async (uri) => ({ path: uri.fsPath, text: await fs.promises.readFile(uri.fsPath, 'utf8').catch(() => '') })));
  return findComponent(components, files);
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const CANCELLED = Symbol('cancelled');

// The picked element's JSX line, from React's creation stack and the dev server's source map.
// null means fall back to the component-name search. Only asks which file when `ask` is set.
async function resolveSource(pick, ask) {
  const frame = parseFrame(pick.stack);
  if (!frame) return null;
  try {
    const found = findSourceMap(await fetchText(frame.url), frame.url);
    if (!found) return null;
    const map = found.map || JSON.parse(await fetchText(found.url));
    const pos = originalPosition(map, frame.line, frame.column);
    if (!pos) return null;
    const rel = sourcePath(pos.source, pos.sourceRoot, found.url || frame.url);
    const glob = `**/${path.posix.basename(rel).replace(/[[\]{}*?]/g, '[$&]')}`;
    const uris = await vscode.workspace.findFiles(glob, '**/node_modules/**');
    const files = matchWorkspaceFile(rel, uris.map((u) => u.fsPath));
    if (!files.length) return null;
    let file = files[0];
    if (files.length > 1) {
      if (!ask) return null;
      const labels = files.map((f) => vscode.workspace.asRelativePath(f));
      const chosen = await vscode.window.showQuickPick(labels, { placeHolder: `${rel} matches several files` });
      if (!chosen) return CANCELLED;
      file = files[labels.indexOf(chosen)];
    }
    return { file, line: pos.line, column: pos.column };
  } catch (err) {
    log.appendLine(`source map lookup failed, using the component name instead: ${err.message}`);
    return null;
  }
}

function openAt(file, line, column) {
  const at = new vscode.Position(line - 1, Math.max(0, column - 1));
  // A browser or Claude tab stays visible: the code opens beside it, not over it.
  const inEditor = vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputText;
  return vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true, selection: new vscode.Range(at, at), viewColumn: inEditor ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside });
}

async function openCode(pick) {
  const exact = await resolveSource(pick, true);
  if (exact === CANCELLED) return;
  if (exact) return openAt(exact.file, exact.line, exact.column);
  const found = await locate(pick.components);
  if (!found) throw new Error(pick.components.length ? `${pick.components.join(', ')} not found in this project` : 'no React component found here');
  let { path: file, line } = found.matches[0];
  if (found.matches.length > 1) {
    const items = found.matches.map((m) => ({ label: vscode.workspace.asRelativePath(m.path), description: `line ${m.line}`, match: m }));
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: `${found.name} is declared in several files` });
    if (!chosen) return;
    ({ path: file, line } = chosen.match);
  }
  await openAt(file, line, 1);
}

const samePath = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

// insertAtMention only reads the active editor, so the file is shown for a moment, and closed again if we opened it.
async function mentionFile(file, line) {
  const wasOpen = vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => samePath(t.input?.uri?.fsPath, file)));
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const selection = line ? new vscode.Range(line - 1, 0, line - 1, doc.lineAt(line - 1).text.length) : undefined;
  await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: false, selection });
  await vscode.commands.executeCommand('claude-vscode.insertAtMention');
  if (wasOpen) return;
  // By path, never "close active": the Claude panel can itself be the active tab.
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (samePath(tab.input?.uri?.fsPath, file)) await vscode.window.tabGroups.close(tab);
    }
  }
}

async function mention(pick) {
  const exact = await resolveSource(pick, false);
  if (exact) pick.source = `${vscode.workspace.asRelativePath(exact.file)}:${exact.line}`;
  else if (!pick.source) {
    // The mention still goes through without a source line.
    const found = await locate(pick.components).catch(() => null);
    if (found) pick.source = found.matches.slice(0, 5).map((m) => `${vscode.workspace.asRelativePath(m.path)}:${m.line}`).join(' or ');
  }
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const dir = path.join(folder || os.tmpdir(), PICKS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  const file = path.join(dir, pickFileName(pick));
  fs.writeFileSync(file, renderSnapshot(pick));

  if (exact) await mentionFile(exact.file, exact.line);
  await mentionFile(file);
  await vscode.commands.executeCommand('claude-vscode.focus');
}

const lastFocused = () => (vscode.window.state.focused ? Date.now() : focusedAt);

const DEV_PORTS = [3000, 3001, 3002, 4200, 4321, 5173, 5174, 8000, 8080];
const proxies = new Map();

async function chooseDevPort() {
  const open = await findOpenPorts(DEV_PORTS);
  if (open.length === 1) return open[0];
  if (open.length > 1) {
    const picked = await vscode.window.showQuickPick(open.map(String), { placeHolder: 'Which dev server should the picker open?' });
    return picked && Number(picked);
  }
  const typed = await vscode.window.showInputBox({
    prompt: 'No dev server found on the usual ports. Which port is yours on?',
    validateInput: (v) => (/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535 ? null : 'Enter a port number'),
  });
  return typed && Number(typed);
}

// ponytail: the Cursor browser command is internal and could change, so it falls back to Simple Browser, then Chrome.
async function openInBrowser(url) {
  const claudeHere = vscode.window.tabGroups.activeTabGroup.tabs.some((t) => String(t.input?.viewType || '').includes('claudeVSCodePanel'));
  if (claudeHere) await vscode.commands.executeCommand('workbench.action.newGroupRight');
  for (const [command, arg] of [['workbench.action.openBrowserEditor', { url }], ['simpleBrowser.api.open', vscode.Uri.parse(url)]]) {
    try {
      await vscode.commands.executeCommand(command, arg);
      return;
    } catch {
      // Try the next one.
    }
  }
  await vscode.env.openExternal(vscode.Uri.parse(url));
}

async function openWithPicker() {
  const targetPort = await chooseDevPort();
  if (!targetPort) return;
  if (!proxies.has(targetPort)) {
    // Same dev port, same picker address, so saved browser data survives between uses.
    const proxy = await startProxy({ targetPort, scriptUrl: `http://127.0.0.1:${BASE_PORT}/picker.js?auto=1`, port: targetPort + 2300 });
    proxies.set(targetPort, proxy);
  }
  await openInBrowser(`http://localhost:${proxies.get(targetPort).port}/`);
}

function handle(req, res) {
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
    return send(200, PICKER_JS, 'text/javascript; charset=utf-8');
  }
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
    chooseTarget(port, lastFocused(), PORTS, probe).then((target) => send(200, JSON.stringify({ port: target })));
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
      log.appendLine(`${origin} ${cleanLogLine(body)}`);
      return send(200, '{"ok":true}');
    }
    let pick;
    try {
      pick = parsePick(JSON.parse(body));
    } catch {
      return send(400, '{"error":"invalid pick"}');
    }
    // One at a time: each mention needs the active editor to itself.
    queue = queue.then(() => (req.url === '/open' ? openCode(pick) : mention(pick))).then(
      () => send(200, '{"ok":true}'),
      (err) => {
        vscode.window.showErrorMessage(`Element to Claude: ${err.message}`);
        send(500, JSON.stringify({ error: err.message }));
      },
    );
  });
}

function listen(wanted) {
  return new Promise((resolve) => {
    const next = http.createServer(handle);
    next.once('error', () => resolve(false));
    next.listen(wanted, '127.0.0.1', () => {
      server?.close();
      server = next;
      port = wanted;
      resolve(true);
    });
  });
}

function activate(context) {
  focusedAt = vscode.window.state.focused ? Date.now() : 0;
  log = vscode.window.createOutputChannel('Element to Claude');
  context.subscriptions.push(
    log,
    vscode.window.onDidChangeWindowState((s) => {
      if (s.focused) focusedAt = Date.now();
    }),
    vscode.commands.registerCommand('elementToClaude.copyScriptTag', async () => {
      await vscode.env.clipboard.writeText(`<script src="http://127.0.0.1:${BASE_PORT}/picker.js" async></script>`);
      vscode.window.showInformationMessage('Script tag copied. Add it to your app in dev only.');
    }),
    vscode.commands.registerCommand('elementToClaude.open', () =>
      openWithPicker().catch((err) => vscode.window.showErrorMessage(`Element to Claude: ${err.message}`)),
    ),
  );

  const button = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  button.text = '$(inspect) Element to Claude';
  button.tooltip = 'Open your dev server with the element picker';
  button.command = 'elementToClaude.open';
  button.show();
  context.subscriptions.push(button);

  // Each Cursor window takes its own port. /target routes a pick to the one focused last.
  (async () => {
    for (const p of PORTS) {
      if (await listen(p)) break;
    }
  })();
  // The script tag always loads from BASE_PORT, so someone has to move down if that window closes.
  const timer = setInterval(() => {
    if (port !== BASE_PORT) listen(BASE_PORT);
  }, 5000);
  context.subscriptions.push({
    dispose() {
      clearInterval(timer);
      server?.close();
      for (const proxy of proxies.values()) proxy.server.close();
    },
  });
}

module.exports = { activate, deactivate() {} };
