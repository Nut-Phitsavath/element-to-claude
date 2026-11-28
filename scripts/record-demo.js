// Records the demo GIF: the playground through the real proxy + picker + pick handler, driven in headless Chrome.
// Frames come from the DevTools screencast; ffmpeg turns them into a GIF. Needs the playground on :5173 (npm run dev in playground/), Chrome and ffmpeg.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const { startProxy } = require(path.join(root, 'proxy'));
const { createHandler } = require(path.join(root, 'server'));
const { findRuleLine } = require(path.join(root, 'core'));
const { positionFromStack } = require(path.join(root, 'sourcemap'));
const OUT = process.argv[2] || path.join(root, 'docs/demo-browser.gif');
const W = 1280, H = 720;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2c-frames-'));

// What the extension would mention for a pick: element line, outermost call site, CSS rule.
async function mentionsFor(pick) {
  const io = { fetchText: async (u) => (await fetch(u)).text(), readFile: async () => '', canRead: () => false };
  const short = (rel, line) => `@${rel.split('/').pop()}#${line}`;
  const out = [];
  const el = await positionFromStack(pick.stack, io);
  if (el) out.push(short(el.rel, el.line));
  const top = pick.owners.length && (await positionFromStack(pick.owners[pick.owners.length - 1].stack, io));
  if (top) out.push(short(top.rel, top.line));
  for (const r of pick.rules) {
    const line = findRuleLine(fs.readFileSync(r.file, 'utf8'), r.selector);
    if (line) { out.push(short(r.file, line)); break; }
  }
  return out;
}

(async () => {
  let resolvePick;
  const picked = new Promise((r) => (resolvePick = r));
  const handle = createHandler({ pickerJs: fs.readFileSync(path.join(root, 'picker.js')), ports: [], ownPort: () => own, lastFocused: () => 0, log() {}, run: async (kind, pick) => resolvePick(pick), onError() {} });
  const ep = http.createServer(handle);
  await new Promise((r) => ep.listen(0, '127.0.0.1', r));
  const own = ep.address().port;
  const proxy = await startProxy({ targetPort: 5173, scriptUrl: () => `http://127.0.0.1:${own}/picker.js?auto=1&port=${own}`, port: 0 });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'e2c-rec-'));
  const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${W},${H}`, '--hide-scrollbars', 'about:blank']);
  const wsUrl = await new Promise((res) => { let e = ''; chrome.stderr.on('data', (d) => { e += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(e); if (m) res(m[1]); }); });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0, sessionId;
  const pending = new Map();
  const frames = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id) pending.get(msg.id)?.(msg.result);
    if (msg.method === 'Page.screencastFrame') {
      const file = path.join(frameDir, `f${String(frames.length).padStart(5, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(msg.params.data, 'base64'));
      frames.push({ file, t: msg.params.metadata.timestamp });
      ws.send(JSON.stringify({ id: ++id, method: 'Page.screencastFrameAck', params: { sessionId: msg.params.sessionId }, sessionId }));
    }
  };
  const cdp = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  ({ sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true }));
  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  const ev = async (e) => (await cdp('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result.value;

  await cdp('Page.navigate', { url: `http://localhost:${proxy.port}/` });
  for (let i = 0; i < 100 && !(await ev("(() => { const c = document.querySelector('.card'); return !!c && Object.keys(c).some((k) => k.startsWith('__reactFiber$')) && !!document.querySelector('[data-element-to-claude]'); })()")); i++) await sleep(200);
  await sleep(1500);

  // A drawn mouse pointer (headless Chrome shows none) and a caption bar; both ignore the mouse so the picker never sees them.
  await ev(`(() => {
    document.getElementById('cards').scrollIntoView({ block: 'start' }); scrollBy(0, -70);
    const cur = document.createElement('div');
    cur.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:22px;height:22px;transform:translate(-100px,-100px)';
    cur.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M3 2l16 9-7 2-3 7z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(cur);
    addEventListener('mousemove', (e) => (cur.style.transform = 'translate(' + (e.clientX - 3) + 'px,' + (e.clientY - 2) + 'px)'), true);
    const cap = document.createElement('div');
    cap.id = 'demo-caption';
    cap.style.cssText = 'position:fixed;left:50%;top:66px;transform:translateX(-50%);z-index:2147483646;pointer-events:none;padding:8px 16px;border-radius:6px;background:#202124;color:#fff;font:600 17px/1.3 ui-monospace,Consolas,monospace;box-shadow:0 2px 10px rgba(0,0,0,.25);white-space:nowrap';
    document.documentElement.appendChild(cap);
  })()`);
  const caption = (text) => ev(`document.getElementById('demo-caption').textContent = ${JSON.stringify(text)}`);
  const center = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  let at = { x: 640, y: 360 };
  const glide = async (sel, ms = 700) => {
    const to = await center(sel);
    const steps = Math.max(8, Math.round(ms / 30));
    for (let i = 1; i <= steps; i++) {
      const k = i / steps, e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + (to.x - at.x) * e, y: at.y + (to.y - at.y) * e });
      await sleep(ms / steps);
    }
    at = to;
  };
  const key = (k, code, kc) => cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: kc });

  await cdp('Page.startScreencast', { format: 'jpeg', quality: 85, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
  await caption('Hover any element: its React component shows');
  await sleep(500);
  await glide('.grid > :nth-child(1) h3', 900);
  await sleep(900);
  await glide('.grid > :nth-child(2) h3', 700);
  await sleep(700);
  await glide('.grid > :nth-child(1) .price', 700);
  await sleep(800);
  await caption('↑ or Alt+scroll: pick the parent');
  await sleep(500);
  await key('ArrowUp', 'ArrowUp', 38);
  await sleep(1300);
  await key('ArrowDown', 'ArrowDown', 40);
  await sleep(600);
  await caption('Click: it is @-mentioned in Claude Code');
  await glide('.grid > :nth-child(1) .badge', 700);
  await sleep(700);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 });
  const mentions = await mentionsFor(await picked);
  await sleep(500);
  await caption(`Claude gets  ${mentions.join('  ')}`);
  await sleep(1800);
  await cdp('Page.stopScreencast');
  await sleep(300);

  // Each frame lasts until the next one; the last holds for 2 s.
  const list = frames.map((f, i) => `file '${f.file.replace(/\\/g, '/')}'\nduration ${((frames[i + 1]?.t ?? f.t + 2) - f.t).toFixed(3)}`).join('\n') + `\nfile '${frames[frames.length - 1].file.replace(/\\/g, '/')}'\n`;
  fs.writeFileSync(path.join(frameDir, 'list.txt'), list);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(frameDir, 'list.txt'), '-vf', 'fps=15,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', '-loop', '0', OUT]);
  console.log('frames', frames.length, 'mentions', mentions.join(' '), 'gif', (fs.statSync(OUT).size / 1024).toFixed(0), 'KB');
  ws.close(); chrome.kill(); proxy.server.close(); ep.close();
  fs.rmSync(frameDir, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
