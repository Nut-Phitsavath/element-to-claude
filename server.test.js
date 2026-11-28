const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createHandler } = require('./server');

const PICK = JSON.stringify({ url: 'http://localhost:3000/', selector: 'button', tag: 'button' });

async function setup(t) {
  const runs = [];
  const handle = createHandler({ pickerJs: 'console.log(1)', ports: [], ownPort: () => 0, lastFocused: () => 0, log() {}, run: async (kind, pick) => runs.push({ kind, pick }), onError() {} });
  const server = http.createServer(handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const post = (path, headers) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: PICK });
  return { runs, post, port: server.address().port };
}

test('a pick from another website is refused and never reaches the editor', async (t) => {
  const { runs, post } = await setup(t);
  const res = await post('/pick', { Origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  assert.equal(runs.length, 0);
});

test('a pick with no Origin is refused', async (t) => {
  const { runs, post } = await setup(t);
  assert.equal((await post('/pick', {})).status, 403);
  assert.equal(runs.length, 0);
});

test('a pick from a localhost page reaches the editor', async (t) => {
  const { runs, post } = await setup(t);
  const res = await post('/pick', { Origin: 'http://localhost:5300' });
  assert.equal(res.status, 200);
  assert.equal(runs[0].kind, 'pick');
  assert.equal(runs[0].pick.selector, 'button');
});

test('alt+click asks for the code instead of a mention', async (t) => {
  const { runs, post } = await setup(t);
  await post('/open', { Origin: 'http://localhost:5300' });
  assert.equal(runs[0].kind, 'open');
});

test('the picker script is served to any page, since a script tag sends no Origin', async (t) => {
  const { port } = await setup(t);
  const res = await fetch(`http://127.0.0.1:${port}/picker.js?auto=1`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'console.log(1)');
});

test('alt+shift+click asks for the stylesheet rule', async (t) => {
  const { runs, post } = await setup(t);
  await post('/css', { Origin: 'http://localhost:5300' });
  assert.equal(runs[0].kind, 'css');
});
