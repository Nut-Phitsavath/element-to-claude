// End to end: the playground in headless Chrome, through the real proxy, picker and pick handler.
// Only the editor is left out: run() records each pick instead of mentioning it.
// Needs Chrome (or CHROME_PATH) and `npm install` in playground/. Run with: npm run test:e2e
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const { pathToFileURL } = require('url');
const { startProxy } = require('./proxy');
const { findRuleLine, findText, ruleDeclarations } = require('./core');
const { createHandler } = require('./server');
const { positionFromStack, stylesheetSource } = require('./sourcemap');

const PLAYGROUND = path.join(__dirname, 'playground');
const VITE = path.join(PLAYGROUND, 'node_modules/vite/dist/node/index.js');
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && fs.existsSync(p));
const skip = !CHROME ? 'Chrome not found, set CHROME_PATH' : !fs.existsSync(VITE) ? 'run npm install in playground/' : false;
const NEXT_APP = path.join(__dirname, 'playground-next');
const NEXT_BIN = path.join(NEXT_APP, 'node_modules/next/dist/bin/next');
const skipNext = !CHROME ? 'Chrome not found, set CHROME_PATH' : !fs.existsSync(NEXT_BIN) ? 'run npm install in playground-next/' : false;

// CDP modifier bits.
const ALT = 1;
const SHIFT = 8;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The line and 1-based column where `needle` starts in a playground source file.
function lineOf(file, needle, root = PLAYGROUND) {
  const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
  const line = lines.findIndex((l) => l.includes(needle));
  return { line: line + 1, column: lines[line].indexOf(needle) + 1 };
}

// The same lookup the extension does: creation stack -> source map (over http, or on disk for Server Components) -> source line.
async function sourceOf({ stack }) {
  const io = { fetchText: async (u) => (await fetch(u)).text(), readFile: (f) => fs.promises.readFile(f, 'utf8'), canRead: (f) => /[\\/]\.next[\\/]/.test(f) };
  const pos = await positionFromStack(stack, io);
  return pos && { file: pos.rel, line: pos.line, column: pos.column };
}

// The extension endpoint, the proxy in front of devPort, and headless Chrome on the proxied page, with helpers to drive it.
async function harness(t, devPort) {
  // The extension's endpoint, recording picks.
  const picks = [];
  const handle = createHandler({
    pickerJs: fs.readFileSync(path.join(__dirname, 'picker.js')),
    ports: [],
    ownPort: () => ownPort,
    lastFocused: () => Date.now(),
    log() {},
    run: async (kind, pick) => picks.push({ kind, pick }),
    onError() {},
  });
  const endpoint = http.createServer(handle);
  await new Promise((r) => endpoint.listen(0, '127.0.0.1', r));
  t.after(() => endpoint.close());
  // Not 5199, so the test also proves the page is told the extension's real port.
  const ownPort = endpoint.address().port;

  const proxy = await startProxy({ targetPort: devPort, scriptUrl: () => `http://127.0.0.1:${ownPort}/picker.js?auto=1&port=${ownPort}`, port: 0 });
  t.after(() => proxy.server.close());
  const pageUrl = `http://localhost:${proxy.port}/`;

  // Headless Chrome, driven over the DevTools protocol.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'e2c-chrome-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1280,900', 'about:blank']);
  t.after(() => {
    chrome.kill();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const wsUrl = await new Promise((resolve, reject) => {
    let err = '';
    chrome.stderr.on('data', (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) resolve(m[1]);
    });
    chrome.on('exit', () => reject(new Error(`Chrome exited: ${err}`)));
  });
  const browser = new WebSocket(wsUrl);
  await new Promise((r) => (browser.onopen = r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  browser.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg);
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.text);
  };
  t.after(() => browser.close());
  let sessionId;
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      browser.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  ({ sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true }));
  await cdp('Runtime.enable');
  await cdp('Page.enable');

  const evaluate = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  const until = async (check, what, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      const v = await check();
      if (v) return v;
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const ui = (expr) => evaluate(`(() => { const r = document.querySelector('[data-element-to-claude]')?.shadowRoot; return r && ${expr}; })()`);
  const picking = () => ui(`r.getElementById('toggle').getAttribute('aria-pressed') === 'true'`);
  // Each test starts clean, so one test's late pick can't shift the next test's count.
  const open = async ({ fresh = true } = {}) => {
    picks.length = 0;
    if (fresh) await evaluate('sessionStorage.clear()').catch(() => {});
    await cdp('Page.navigate', { url: pageUrl });
    await until(() => ui('true'), 'the picker to load');
    // Server-rendered HTML (Next) shows before React hydrates it, and the picker needs React's data on the element.
    await until(() => evaluate("(() => { const c = document.querySelector('.card'); return !!c && Object.keys(c).some((k) => k.startsWith('__reactFiber$')); })()"), 'React to render', 20000);
  };
  // Scrolls the element into view and clicks its middle like a mouse would.
  const click = async (selector, modifiers = 0) => {
    const at = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1, modifiers });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1, modifiers });
  };
  const key = (k, code, keyCode, modifiers = 0) => cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
  // Moves the mouse onto an element; wheel() then scrolls where the mouse is.
  let mouse = { x: 0, y: 0 };
  const hover = async (selector) => {
    mouse = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...mouse });
  };
  const wheel = (deltaY, modifiers = 0) => cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', ...mouse, deltaX: 0, deltaY, modifiers });
  const label = () => ui(`r.getElementById('label').textContent`);
  const nextPicks = (n) => until(() => picks.length >= n && picks.splice(0, n), `${n} pick(s)`);

  // A cold Vite server optimizes dependencies on the first visit and then reloads the page,
  // which would swallow a click mid-test. One visit up front gets that out of the way.
  await cdp('Page.navigate', { url: pageUrl });
  await until(() => evaluate("!!document.querySelector('.card')"), 'the first load');
  await sleep(2000);
  return { picks, errors, evaluate, until, ui, picking, open, click, key, nextPicks, hover, wheel, label };
}

test('picking in a real browser', { skip, timeout: 120000 }, async (t) => {
  // Dev server, in-process so Vite's one-server-per-project lock doesn't trip over a running `npm run dev`.
  const { createServer } = await import(pathToFileURL(VITE).href);
  const vite = await createServer({ root: PLAYGROUND, configFile: path.join(PLAYGROUND, 'vite.config.js'), logLevel: 'silent', server: { port: 0, strictPort: false } });
  await vite.listen();
  t.after(() => vite.close());
  const devPort = vite.httpServer.address().port;
  const { picks, errors, evaluate, until, ui, picking, open, click, key, nextPicks, hover, wheel, label } = await harness(t, devPort);

  await t.test('the picker is on when the page first opens', async () => {
    await open();
    assert.equal(await picking(), true);
  });

  await t.test('a click mentions the element with its component and exact JSX line', async () => {
    await open();
    await click('.card .price');
    const [{ kind, pick }] = await nextPicks(1);
    assert.equal(kind, 'pick');
    assert.equal(pick.tag, 'p');
    assert.match(pick.selector, /article:nth-of-type\(1\) > p$/);
    assert.deepEqual(pick.components.slice(0, 2), ['ProductCard', 'App']);
    // No HTML or styles leave the page; the text only helps find the code (the price is passed in by App, so its call site is marked).
    assert.equal(pick.html, undefined);
    assert.equal(pick.text, '$3.50');
    assert.deepEqual(pick.owners.map((o) => o.hasText), [true]);
    const want = lineOf('src/components/ProductCard.jsx', '<p className="price">');
    assert.deepEqual(await sourceOf(pick), { file: 'src/components/ProductCard.jsx', ...want });
    assert.equal(await picking(), false, 'a plain click stops picking');
    assert.match(await ui(`r.getElementById('toast').textContent`), /Mentioned in Claude/);
  });

  await t.test('alt+click asks for the code, down to the column in a long line', async () => {
    await open();
    await click('.stack .over', ALT);
    const [{ kind, pick }] = await nextPicks(1);
    assert.equal(kind, 'open');
    const want = lineOf('src/App.jsx', '<div className="over">');
    assert.deepEqual(await sourceOf(pick), { file: 'src/App.jsx', ...want });
  });

  await t.test('a pick names the stylesheet rule that styles the element, down to its line', async () => {
    await open();
    await click('.stack .over');
    const [{ pick }] = await nextPicks(1);
    // .over is the rule for this box; ".under, .over" also matches but comes earlier in the file.
    assert.equal(pick.rules[0].selector, '.over');
    assert.match(pick.rules[0].file, /playground\/src\/index\.css$/);
    assert.ok(pick.rules.some((r) => r.selector === '.under, .over'));
    const css = fs.readFileSync(path.join(PLAYGROUND, 'src/index.css'), 'utf8');
    assert.equal(findRuleLine(css, pick.rules[0].selector), lineOf('src/index.css', '.over { inset').line);
    assert.equal(pick.rules[0].shared, false);
  });

  await t.test('a rule that does not name the element, like input, select, button, is marked shared', async () => {
    await open();
    await click('.grid > :nth-child(1) button');
    const [{ pick }] = await nextPicks(1);
    assert.equal(pick.rules[0].selector, 'input, select, button');
    assert.equal(pick.rules[0].shared, true);
    // "Add to cart" is written in ProductCard itself: no call site passed it in, and Alt+click lands on the element's own line.
    assert.equal(pick.text, 'Add to cart');
    assert.deepEqual(pick.owners.map((o) => o.hasText), [false]);
    const el = await sourceOf(pick);
    const src = fs.readFileSync(path.join(PLAYGROUND, el.file), 'utf8');
    assert.deepEqual(findText(src, el.line, pick.text), { ...lineOf(el.file, 'Add to cart'), length: 11 });
  });

  await t.test('Alt+Shift+click values: the .badge rule lists its declarations with each value located', async () => {
    const css = fs.readFileSync(path.join(PLAYGROUND, 'src/index.css'), 'utf8');
    const decls = ruleDeclarations(css, findRuleLine(css, '.badge'));
    // The colour itself is whatever the playground has now; what matters is that the located range is exactly the value.
    const bg = decls.find((d) => d.prop === 'background');
    assert.match(bg.value, /^#[0-9a-f]{3,8}$/i);
    assert.equal(css.split('\n')[bg.line - 1].slice(bg.column - 1, bg.column - 1 + bg.length), bg.value);
  });

  await t.test('a badge knows where <Badge> and <ProductCard tag="New"> are used, so its text can be traced', async () => {
    await open();
    await click('.grid > :nth-child(1) .badge');
    const [{ pick }] = await nextPicks(1);
    assert.deepEqual(await sourceOf(pick), { file: 'src/components/Badge.jsx', ...lineOf('src/components/Badge.jsx', '<span') });
    assert.deepEqual(pick.owners.map((o) => o.name), ['Badge', 'ProductCard']);
    assert.deepEqual(await sourceOf(pick.owners[0]), { file: 'src/components/ProductCard.jsx', ...lineOf('src/components/ProductCard.jsx', '<Badge>') });
    assert.deepEqual(await sourceOf(pick.owners[1]), { file: 'src/App.jsx', ...lineOf('src/App.jsx', '<ProductCard name="Iced latte"') });
    // Both got "New" as a prop; the outermost call site is where it is written, so Alt+click selects it there.
    assert.equal(pick.text, 'New');
    assert.deepEqual(pick.owners.map((o) => o.hasText), [true, true]);
    const call = await sourceOf(pick.owners[1]);
    const app = fs.readFileSync(path.join(PLAYGROUND, 'src/App.jsx'), 'utf8');
    const want = lineOf('src/App.jsx', '<ProductCard name="Iced latte"');
    assert.deepEqual(findText(app, call.line, 'New'), { line: want.line, column: app.split('\n')[want.line - 1].indexOf('"New"') + 2, length: 3 });
  });

  await t.test('an element written in the root component has no call sites to offer', async () => {
    await open();
    await click('.stack .over');
    const [{ pick }] = await nextPicks(1);
    assert.deepEqual(pick.owners, []);
  });

  await t.test('alt+shift+click asks for the CSS and stops picking', async () => {
    await open();
    await click('.stack .over', ALT | SHIFT);
    const [{ kind }] = await nextPicks(1);
    assert.equal(kind, 'css');
    assert.equal(await picking(), false);
  });

  await t.test('shift+click picks several and keeps picking on', async () => {
    await open();
    await click('.grid > :nth-child(1) h3', SHIFT);
    await click('.grid > :nth-child(3) h3', SHIFT);
    const got = await nextPicks(2);
    assert.deepEqual(got.map((g) => g.pick.selector.match(/article:nth-of-type\((\d)\) > h3$/)?.[1]), ['1', '3']);
    assert.equal(await picking(), true);
  });

  await t.test('while picking, a click does not reach the app', async () => {
    await open();
    await click('.form button[type=submit]');
    const [{ pick }] = await nextPicks(1);
    assert.equal(pick.tag, 'button');
    await sleep(300);
    assert.equal(await evaluate("!!document.querySelector('.form [role=status]')"), false, 'the form was not submitted');
  });

  await t.test('Esc stops picking: clicks reach the app again and send nothing', async () => {
    await open();
    await key('Escape', 'Escape', 27);
    assert.equal(await picking(), false);
    await click('.form button[type=submit]');
    await until(() => evaluate("!!document.querySelector('.form [role=status]')"), 'the form to submit');
    await sleep(500);
    assert.equal(picks.length, 0);
  });

  await t.test('Alt+Shift+X turns picking back on, and it survives a re-render', async () => {
    await open();
    await key('Escape', 'Escape', 27);
    await click('.form button[type=submit]');
    await until(() => evaluate("!!document.querySelector('.form [role=status]')"), 'the form to submit');
    await key('X', 'KeyX', 88, ALT | SHIFT);
    assert.equal(await picking(), true);
    await click('.form [role=status]');
    const [{ pick }] = await nextPicks(1);
    assert.equal(pick.components[0], 'SignupForm');
  });

  await t.test('a refresh does not turn picking back on by itself', async () => {
    await open();
    await key('Escape', 'Escape', 27);
    await open({ fresh: false });
    assert.equal(await picking(), false);
  });

  await t.test('↑ picks the parent and ↓ goes back, then a click picks that level', async () => {
    await open();
    await hover('.grid > :nth-child(1) .price');
    assert.match(await label(), /^p\.price/);
    await key('ArrowUp', 'ArrowUp', 38);
    assert.match(await label(), /^article\.card/);
    await key('ArrowDown', 'ArrowDown', 40);
    assert.match(await label(), /^p\.price/);
    await key('ArrowUp', 'ArrowUp', 38);
    await click('.grid > :nth-child(1) .price');
    const [{ pick }] = await nextPicks(1);
    assert.equal(pick.tag, 'article');
    assert.equal(pick.components[0], 'ProductCard');
  });

  await t.test('Alt+scroll climbs one level per notch; a plain scroll leaves the level alone', async () => {
    await open();
    await hover('.grid > :nth-child(1) .price');
    await wheel(-100, ALT);
    await until(async () => /^article\.card/.test(await label()), 'Alt+scroll up to reach the card');
    await sleep(200);
    await wheel(-100, ALT);
    await until(async () => /^div\.grid/.test(await label()), 'a second notch to reach the grid');
    await sleep(200);
    await wheel(100, ALT);
    await until(async () => /^article\.card/.test(await label()), 'Alt+scroll down to come back to the card');
    await wheel(100);
    await sleep(300);
    assert.match(await label(), /^article\.card/);
  });

  await t.test('the page throws no errors', () => {
    assert.deepEqual(errors, []);
  });
});

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// next dev starts worker processes, so the whole tree has to go.
function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else process.kill(-child.pid, 'SIGKILL');
}

// Next renders Server Components from compiled chunks on disk, bundles React under other chunk names,
// and serves CSS as built files: each of those has its own check here.
test('picking in a real Next.js app', { skip: skipNext, timeout: 240000 }, async (t) => {
  let devPort = await freePort();
  const next = spawn(process.execPath, [NEXT_BIN, 'dev', '-p', String(devPort)], { cwd: NEXT_APP, detached: process.platform !== 'win32' });
  let out = '';
  next.stdout.on('data', (d) => (out += d));
  next.stderr.on('data', (d) => (out += d));
  t.after(() => killTree(next));
  // The first compile can take a while.
  for (const end = Date.now() + 120000; ; await sleep(500)) {
    if (next.exitCode !== null) {
      // Next allows one dev server per project: reuse the one the user already has running.
      const running = /already running[\s\S]*?localhost:(\d+)/.exec(out);
      if (!running) throw new Error(`next dev exited:\n${out}`);
      devPort = Number(running[1]);
    }
    if (await fetch(`http://localhost:${devPort}/`).then((r) => r.ok, () => false)) break;
    if (Date.now() > end) throw new Error(`next dev did not answer:\n${out}`);
  }

  const { errors, open, click, nextPicks } = await harness(t, devPort);
  const at = (pos, file, needle) => {
    assert.ok(pos, `no position for ${file}`);
    assert.ok(pos.file.replace(/\\/g, '/').endsWith(file), `${pos.file} is not ${file}`);
    assert.equal(pos.line, lineOf(file, needle, NEXT_APP).line, `${file} line`);
  };

  await t.test('a Server Component element and its call sites map to the project, not into React', async () => {
    await open();
    await click('.grid > :nth-child(1) .badge');
    const [{ pick }] = await nextPicks(1);
    at(await sourceOf(pick), 'src/components/Badge.tsx', '<span');
    assert.deepEqual(pick.owners.map((o) => o.name), ['Badge', 'ProductCard']);
    at(await sourceOf(pick.owners[0]), 'src/components/ProductCard.tsx', '<Badge>');
    at(await sourceOf(pick.owners[1]), 'src/app/page.tsx', '<ProductCard name="Iced latte"');
  });

  await t.test('a Client Component element maps past the React runtime Next bundles with it', async () => {
    await open();
    await click('.cart');
    const [{ pick }] = await nextPicks(1);
    at(await sourceOf(pick), 'src/components/CartButton.tsx', '<button');
    assert.equal(pick.owners[0].name, 'CartButton');
    at(await sourceOf(pick.owners[0]), 'src/app/page.tsx', '<CartButton');
  });

  await t.test("a rule in Next's built CSS maps back to globals.css", async () => {
    await open();
    await click('.over');
    const [{ pick }] = await nextPicks(1);
    assert.equal(pick.rules[0].selector, '.over');
    const rel = await stylesheetSource(pick.rules[0].file, '.over', { fetchText: async (u) => (await fetch(u)).text() });
    assert.ok(rel && rel.endsWith('src/app/globals.css'), `${rel} is not globals.css`);
    const css = fs.readFileSync(path.join(NEXT_APP, 'src/app/globals.css'), 'utf8');
    assert.equal(findRuleLine(css, '.over'), lineOf('src/app/globals.css', '.over { background', NEXT_APP).line);
  });

  await t.test('the page throws no errors', () => {
    assert.deepEqual(errors, []);
  });
});
