const vscode = require('vscode');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { findComponent, isProjectSource, parseSource, findRuleLine, findText, ruleDeclarations } = require('./core');
const { startProxy, findOpenPorts, isHttps } = require('./proxy');
const { matchWorkspaceFile, positionFromStack, stylesheetSource } = require('./sourcemap');
const { createHandler } = require('./server');

const BASE_PORT = 5199;
const PORT_COUNT = 10;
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
  // No redirects: a localhost URL must not lead the extension to another host.
  const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const CANCELLED = Symbol('cancelled');

// The workspace file a path from the page or a source map points at. Only asks which file when `ask` is set.
async function findWorkspaceFile(rel, ask) {
  const glob = `**/${path.posix.basename(rel).replace(/[[\]{}*?]/g, '[$&]')}`;
  const uris = await vscode.workspace.findFiles(glob, '**/node_modules/**');
  const files = matchWorkspaceFile(rel, uris.map((u) => u.fsPath));
  if (files.length < 2) return files[0] || null;
  if (!ask) return null;
  const labels = files.map((f) => vscode.workspace.asRelativePath(f));
  const chosen = await vscode.window.showQuickPick(labels, { placeHolder: `${rel} matches several files` });
  return chosen ? files[labels.indexOf(chosen)] : CANCELLED;
}

// One pick maps several stacks through the same modules, so each URL is fetched once per pick.
function cachedFetch() {
  const seen = new Map();
  return (url) => {
    if (!seen.has(url)) seen.set(url, fetchText(url));
    return seen.get(url);
  };
}

// Server Component frames name a file on disk, and the page chooses that name: only Next's build output inside an open folder is read.
function canRead(file) {
  const full = path.resolve(file);
  return /[\\/]\.next[\\/]/.test(full) && /\.(js|map)$/.test(full) && !!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(full));
}
const io = (get = fetchText) => ({ fetchText: get, readFile: (f) => fs.promises.readFile(path.resolve(f), 'utf8'), canRead });

// The picked element's file and line in the workspace. null means fall back to the component-name search.
// A file without a line (Vue) comes back with line null.
async function resolveSource(pick, ask) {
  try {
    let pos = await positionFromStack(pick.stack, io());
    if (!pos) {
      // React 18, Vue and Svelte say where the element came from directly.
      const s = parseSource(pick.source);
      if (s) pos = { rel: s.path.replace(/\\/g, '/'), line: s.line, column: s.column };
    }
    if (!pos) return null;
    const file = await findWorkspaceFile(pos.rel, ask);
    if (!file || file === CANCELLED) return file;
    return { file, line: pos.line, column: pos.column };
  } catch (err) {
    log.appendLine(`source lookup failed, using the component name instead: ${err.message}`);
    return null;
  }
}

// Where the components around the element are used, nearest first, as workspace lines: for a badge's text,
// <Badge> in ProductCard.jsx, then <ProductCard tag="New"> in App.jsx. React 19 only; others send no owners.
async function resolveChain(pick) {
  const get = cachedFetch();
  const chain = [];
  for (const owner of pick.owners) {
    try {
      const pos = await positionFromStack(owner.stack, io(get));
      const file = pos && (await findWorkspaceFile(pos.rel, false));
      if (file && file !== CANCELLED) chain.push({ file, line: pos.line, column: pos.column, name: owner.name, hasText: owner.hasText });
    } catch (err) {
      log.appendLine(`call site lookup failed for <${owner.name}>: ${err.message}`);
    }
  }
  return chain;
}

// The stylesheet line of the first rule the page says styles this element, if it is in the project as written.
// Tailwind, CSS modules and CSS-in-JS produce selectors the source doesn't contain, so they find nothing here.
// A rule's file is Vite's path for the stylesheet, or the URL of a built CSS file (Next), mapped back through its source map.
async function resolveRule(pick, ask) {
  const get = cachedFetch();
  for (const rule of pick.rules) {
    try {
      const built = /^https?:/i.test(rule.file);
      const rel = built ? (await stylesheetSource(rule.file, rule.selector, io(get))) || new URL(rule.file).pathname : rule.file;
      const file = await findWorkspaceFile(rel.replace(/\\/g, '/').replace(/\?.*$/, ''), ask);
      if (file === CANCELLED) return CANCELLED;
      if (!file) continue;
      const line = findRuleLine(await fs.promises.readFile(file, 'utf8'), rule.selector);
      if (line) return { file, line, column: 1, selector: rule.selector, shared: rule.shared };
    } catch (err) {
      log.appendLine(`stylesheet lookup failed for ${rule.file}: ${err.message}`);
    }
  }
  return null;
}

// With a length, that much is selected, so typing replaces it.
// A short flash in the theme's find-match colours, so the spot stands out more than a plain selection.
let flash = null;
let flashTimer;

async function openAt(file, line, column, length = 0) {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  // A stale build can point past the end of an edited file: the position is kept inside it.
  const at = doc.validatePosition(new vscode.Position(Math.max(0, line - 1), Math.max(0, column - 1)));
  const selection = doc.validateRange(new vscode.Range(at, at.translate(0, length)));
  // A browser or Claude tab stays visible: the code opens beside it, not over it.
  const inEditor = vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputText;
  const editor = await vscode.window.showTextDocument(doc, { preview: true, selection, viewColumn: inEditor ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside });
  // Centred, so a value far along a long one-line rule is on screen too.
  editor.revealRange(selection, vscode.TextEditorRevealType.InCenter);
  if (!flash) return editor;
  clearTimeout(flashTimer);
  editor.setDecorations(flash, [length ? selection : editor.document.lineAt(at.line).range]);
  flashTimer = setTimeout(() => editor.setDecorations(flash, []), 1500);
  return editor;
}

// The editor's copy, so unsaved changes count.
const docText = async (file) => (await vscode.workspace.openTextDocument(vscode.Uri.file(file))).getText();

// Where the clicked text is written: at the call site that passed it in as a prop (outermost first), else in the element's own JSX.
async function textSpot(pick, exact, chain) {
  if (!pick.text) return null;
  for (const place of [...chain.filter((c) => c.hasText).reverse(), exact]) {
    const hit = findText(await docText(place.file), place.line || 1, pick.text);
    if (hit) return { file: place.file, ...hit };
  }
  return null;
}

// Offers the rule's declarations and selects the chosen value, ready to type over. One declaration opens straight away.
async function openRule(rule) {
  const decls = ruleDeclarations(await docText(rule.file), rule.line);
  if (decls.length < 2) return decls.length ? openAt(rule.file, decls[0].line, decls[0].column, decls[0].length) : openAt(rule.file, rule.line, 1);
  const where = vscode.workspace.asRelativePath(rule.file);
  const items = decls.map((d) => ({ label: `${d.prop}: ${d.value}`, description: `${where}:${d.line}`, d }));
  const placeHolder = rule.shared ? `Change which value? ${rule.selector} is shared: it restyles other elements too` : `Change which value of ${rule.selector}?`;
  const chosen = await vscode.window.showQuickPick(items, { placeHolder });
  if (chosen) await openAt(rule.file, chosen.d.line, chosen.d.column, chosen.d.length);
}

async function openCode(pick) {
  const exact = await resolveSource(pick, true);
  if (exact === CANCELLED) return;
  if (exact) {
    const [allChain, rule] = await Promise.all([resolveChain(pick), resolveRule(pick, false)]);
    const chain = allChain.filter((c) => !(samePath(c.file, exact.file) && c.line === exact.line));
    const spot = await textSpot(pick, exact, chain);
    const decls = rule ? ruleDeclarations(await docText(rule.file), rule.line) : [];
    const where = (file, line) => `${vscode.workspace.asRelativePath(file)}:${line}`;
    const lineText = (file, line) => vscode.workspace.openTextDocument(vscode.Uri.file(file)).then((d) => d.lineAt(line - 1).text.trim(), () => '');
    const group = (label) => ({ label, kind: vscode.QuickPickItemKind.Separator });
    // One list for every small change: the text (first, so Enter edits it), each style value, then the code around it.
    const targets = [
      ...(spot ? [group('Text'), { label: `"${pick.text}"`, description: where(spot.file, spot.line), go: () => openAt(spot.file, spot.line, spot.column, spot.length) }] : []),
      ...(decls.length ? [group(`Style · ${rule.selector}${rule.shared ? ' (shared: restyles other elements too)' : ''}`)] : []),
      ...decls.map((d) => ({ label: `${d.prop}: ${d.value}`, description: where(rule.file, d.line), go: () => openAt(rule.file, d.line, d.column, d.length) })),
      ...(rule && !decls.length ? [group('Style'), { label: rule.selector, description: where(rule.file, rule.line), go: () => openAt(rule.file, rule.line, 1) }] : []),
      group('Code'),
      { label: 'the element itself', description: where(exact.file, exact.line || 1), detail: exact.line ? await lineText(exact.file, exact.line) : '', go: () => openAt(exact.file, exact.line || 1, exact.column) },
      ...(await Promise.all(chain.map(async (c) => ({ label: `where <${c.name}> is used`, description: where(c.file, c.line), detail: await lineText(c.file, c.line), go: () => openAt(c.file, c.line, c.column) })))),
    ];
    const choices = targets.filter((t) => t.go);
    if (choices.length === 1) return choices[0].go();
    const chosen = await vscode.window.showQuickPick(targets, { placeHolder: 'Change the text, a style value, or open the code' });
    if (chosen) await chosen.go();
    return;
  }
  const found = await locate(pick.components);
  // Names come from the page: only plain identifiers go into the message.
  const names = pick.components.filter((c) => /^[A-Za-z_]\w*$/.test(c));
  if (!found) throw new Error(names.length ? `${names.join(', ')} not found in this project` : 'no component found here');
  let { path: file, line } = found.matches[0];
  if (found.matches.length > 1) {
    const items = found.matches.map((m) => ({ label: vscode.workspace.asRelativePath(m.path), description: `line ${m.line}`, match: m }));
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: `${found.name} is declared in several files` });
    if (!chosen) return;
    ({ path: file, line } = chosen.match);
  }
  await openAt(file, line, 1);
}

async function openCss(pick) {
  const rule = await resolveRule(pick, true);
  if (rule === CANCELLED) return;
  if (!rule) throw new Error('no stylesheet rule in this project styles it. Tailwind, inline and CSS-in-JS styles live in the JSX: use Alt+click');
  await openRule(rule);
}

const samePath = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

// insertAtMention only reads the active editor, so the file is shown for a moment, and closed again if we opened it.
async function mentionFile(file, line) {
  const wasOpen = vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => samePath(t.input?.uri?.fsPath, file)));
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const selection = line ? doc.lineAt(Math.min(line, doc.lineCount) - 1).range : undefined;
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

// Mentions only files the project already has: the element's source line, where its component is used, and the CSS rule.
async function mention(pick) {
  const rel = (f, line) => vscode.workspace.asRelativePath(f) + (line ? `:${line}` : '');
  const mentions = [];
  const exact = await resolveSource(pick, false);
  if (exact) {
    mentions.push(exact);
    // The call site that passed the clicked text in as a prop (tag="New"), outermost first. Text written in the element itself needs no extra mention.
    const top = (await resolveChain(pick)).filter((c) => c.hasText).pop();
    if (top && !(samePath(top.file, exact.file) && top.line === exact.line)) mentions.push(top);
  } else {
    const found = await locate(pick.components).catch(() => null);
    // Several files declaring the name are all mentioned: Claude can tell which one the page uses.
    if (found) mentions.push(...found.matches.slice(0, 3).map((m) => ({ file: m.path, line: m.line })));
  }
  const rule = await resolveRule(pick, false);
  if (rule) mentions.push(rule);
  if (!mentions.length) throw new Error('no source file or stylesheet in this project matches it');

  try {
    for (const m of mentions) await mentionFile(m.file, m.line);
    await vscode.commands.executeCommand('claude-vscode.focus');
  } catch (err) {
    // These Claude Code commands are internal and could be renamed, so say what to mention by hand.
    log.appendLine(`mention failed: ${err.message}`);
    const text = mentions.map((m) => `@${rel(m.file, m.line)}`).join(' ');
    await vscode.env.clipboard.writeText(text);
    throw new Error(`couldn't reach the Claude panel. Paste ${text} from your clipboard into Claude.`);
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
  const secure = await isHttps(targetPort);
  // A dev server restarted with https switched on or off needs a new proxy.
  if (proxies.has(targetPort) && proxies.get(targetPort).secure !== secure) {
    proxies.get(targetPort).server.close();
    proxies.delete(targetPort);
  }
  if (!proxies.has(targetPort)) {
    // The page is told this window's port, so a foreign app holding BASE_PORT doesn't hide the picker.
    const scriptUrl = () => `http://127.0.0.1:${port || BASE_PORT}/picker.js?auto=1&port=${port || BASE_PORT}`;
    // Same dev port, same picker address, so saved browser data survives between uses.
    const proxy = await startProxy({ targetPort, scriptUrl, port: targetPort + 2300, secure });
    proxies.set(targetPort, { ...proxy, secure });
    log.appendLine(`picker address localhost:${proxy.port} in front of ${secure ? 'https' : 'http'}://localhost:${targetPort}`);
  }
  await openInBrowser(`http://localhost:${proxies.get(targetPort).port}/`);
}

const RUN = { pick: mention, open: openCode, css: openCss };

const handle = createHandler({
  pickerJs: PICKER_JS,
  ports: PORTS,
  ownPort: () => port,
  lastFocused,
  log: (line) => log.appendLine(line),
  run: (kind, pick) => RUN[kind](pick),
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
  flash = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    border: '2px solid',
    borderColor: new vscode.ThemeColor('editor.findMatchBorder'),
    borderRadius: '2px',
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.findMatchForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Center,
  });
  const watcher = vscode.workspace.createFileSystemWatcher(SOURCE_GLOB);
  context.subscriptions.push(
    log,
    flash,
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
