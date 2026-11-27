const vscode = require('vscode');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { renderSnapshot, pickFileName, findComponent, isProjectSource, parseSource, oldPicks } = require('./core');
const { startProxy, findOpenPorts, isHttps } = require('./proxy');
const { parseFrame, findSourceMap, originalPosition, sourcePath, matchWorkspaceFile } = require('./sourcemap');
const { createHandler } = require('./server');

const BASE_PORT = 5199;
const PORT_COUNT = 10;
const PICKS_DIR = '.element-picks';
const PORTS = Array.from({ length: PORT_COUNT }, (_, i) => BASE_PORT + i);
const PICKER_JS = fs.readFileSync(path.join(__dirname, 'picker.js'));
const SOURCE_GLOB = '**/*.{tsx,jsx,ts,js}';

let server = null;
let port = null;
let focusedAt = 0;
let log = { appendLine() {} };

// path -> text, so a pick doesn't re-read every source file. The watcher in activate() drops stale entries.
// shortcut: keeps the project's source text in memory, fine for apps up to tens of MB of code; bound it if users report memory use.
let sources = null;

async function projectSources() {
  if (!sources) {
    const uris = await vscode.workspace.findFiles(SOURCE_GLOB, '**/node_modules/**');
    sources = new Map(uris.map((u) => u.fsPath).filter((p) => isProjectSource(vscode.workspace.asRelativePath(p))).map((p) => [p, null]));
  }
  const cache = sources;
  const missing = [...cache].filter(([, text]) => text === null).map(([p]) => p);
  await Promise.all(missing.map(async (p) => cache.set(p, await fs.promises.readFile(p, 'utf8').catch(() => ''))));
  return [...cache].map(([p, text]) => ({ path: p, text }));
}

async function locate(components) {
  if (!components.length) return null;
  return findComponent(components, await projectSources());
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const CANCELLED = Symbol('cancelled');

// React 19: where the element's JSX ran, from its creation stack and the dev server's source map.
async function positionFromStack(stack) {
  const frame = parseFrame(stack);
  if (!frame) return null;
  const found = findSourceMap(await fetchText(frame.url), frame.url);
  if (!found) return null;
  const map = found.map || JSON.parse(await fetchText(found.url));
  const pos = originalPosition(map, frame.line, frame.column);
  if (!pos) return null;
  return { rel: sourcePath(pos.source, pos.sourceRoot, found.url || frame.url), line: pos.line, column: pos.column };
}

// The picked element's file and line in the workspace. null means fall back to the component-name search.
// Only asks which file when `ask` is set. A file without a line (Vue) comes back with line null.
async function resolveSource(pick, ask) {
  try {
    let pos = await positionFromStack(pick.stack);
    if (!pos) {
      // React 18, Vue and Svelte say where the element came from directly.
      const s = parseSource(pick.source);
      if (s) pos = { rel: s.path.replace(/\\/g, '/'), line: s.line, column: s.column };
    }
    if (!pos) return null;
    const glob = `**/${path.posix.basename(pos.rel).replace(/[[\]{}*?]/g, '[$&]')}`;
    const uris = await vscode.workspace.findFiles(glob, '**/node_modules/**');
    const files = matchWorkspaceFile(pos.rel, uris.map((u) => u.fsPath));
    if (!files.length) return null;
    let file = files[0];
    if (files.length > 1) {
      if (!ask) return null;
      const labels = files.map((f) => vscode.workspace.asRelativePath(f));
      const chosen = await vscode.window.showQuickPick(labels, { placeHolder: `${pos.rel} matches several files` });
      if (!chosen) return CANCELLED;
      file = files[labels.indexOf(chosen)];
    }
    return { file, line: pos.line, column: pos.column };
  } catch (err) {
    log.appendLine(`source lookup failed, using the component name instead: ${err.message}`);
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
  if (exact) return openAt(exact.file, exact.line || 1, exact.column);
  const found = await locate(pick.components);
  if (!found) throw new Error(pick.components.length ? `${pick.components.join(', ')} not found in this project` : 'no component found here');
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
  try {
    await vscode.commands.executeCommand('claude-vscode.insertAtMention');
  } finally {
    if (!wasOpen) {
      // By path, never "close active": the Claude panel can itself be the active tab.
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          if (samePath(tab.input?.uri?.fsPath, file)) await vscode.window.tabGroups.close(tab);
        }
      }
    }
  }
}

function picksDir() {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  return path.join(folder || os.tmpdir(), PICKS_DIR);
}

async function mention(pick) {
  const exact = await resolveSource(pick, false);
  if (exact) pick.source = vscode.workspace.asRelativePath(exact.file) + (exact.line ? `:${exact.line}` : '');
  else if (!pick.source) {
    // The mention still goes through without a source line.
    const found = await locate(pick.components).catch(() => null);
    if (found) pick.source = found.matches.slice(0, 5).map((m) => `${vscode.workspace.asRelativePath(m.path)}:${m.line}`).join(' or ');
  }
  const dir = picksDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  const file = path.join(dir, pickFileName(pick));
  fs.writeFileSync(file, renderSnapshot(pick));

  try {
    if (exact) await mentionFile(exact.file, exact.line);
    await mentionFile(file);
    await vscode.commands.executeCommand('claude-vscode.focus');
  } catch (err) {
    // These Claude Code commands are internal and could be renamed, so the pick must still reach Claude by hand.
    log.appendLine(`mention failed: ${err.message}`);
    const rel = vscode.workspace.asRelativePath(file);
    await vscode.env.clipboard.writeText(`@${rel}`);
    throw new Error(`couldn't reach the Claude panel. Saved to ${rel}; paste @${rel} from your clipboard into Claude.`);
  }
}

// The folder only grows otherwise; anything older than a week is gone.
async function deleteOldPicks() {
  if (!vscode.workspace.workspaceFolders) return;
  const dir = picksDir();
  try {
    const names = await fs.promises.readdir(dir);
    const files = await Promise.all(names.map(async (name) => ({ name, mtimeMs: (await fs.promises.stat(path.join(dir, name))).mtimeMs })));
    await Promise.all(oldPicks(files, Date.now()).map((name) => fs.promises.unlink(path.join(dir, name))));
  } catch {
    // No folder yet, or a file vanished meanwhile: nothing to clean.
  }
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
    const secure = await isHttps(targetPort);
    // The page is told this window's port, so a foreign app holding BASE_PORT doesn't hide the picker.
    const scriptUrl = () => `http://127.0.0.1:${port || BASE_PORT}/picker.js?auto=1&port=${port || BASE_PORT}`;
    // Same dev port, same picker address, so saved browser data survives between uses.
    const proxy = await startProxy({ targetPort, scriptUrl, port: targetPort + 2300, secure });
    proxies.set(targetPort, proxy);
    log.appendLine(`picker address localhost:${proxy.port} in front of ${secure ? 'https' : 'http'}://localhost:${targetPort}`);
  }
  await openInBrowser(`http://localhost:${proxies.get(targetPort).port}/`);
}

const handle = createHandler({
  pickerJs: PICKER_JS,
  ports: PORTS,
  ownPort: () => port,
  lastFocused,
  log: (line) => log.appendLine(line),
  run: (kind, pick) => (kind === 'open' ? openCode(pick) : mention(pick)),
  onError: (err) => vscode.window.showErrorMessage(`Element to Claude: ${err.message}`),
});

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
  const watcher = vscode.workspace.createFileSystemWatcher(SOURCE_GLOB);
  context.subscriptions.push(
    log,
    watcher,
    watcher.onDidChange((uri) => sources?.has(uri.fsPath) && sources.set(uri.fsPath, null)),
    watcher.onDidCreate(() => (sources = null)),
    watcher.onDidDelete(() => (sources = null)),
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
  context.subscriptions.push(button);
  // Only web projects get the button; the command palette entry works everywhere.
  vscode.workspace.findFiles('**/package.json', '**/node_modules/**', 1).then((found) => found.length && button.show());

  deleteOldPicks();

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
