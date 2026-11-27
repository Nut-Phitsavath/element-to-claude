const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseFrame, findSourceMap, originalPosition, sourcePath, matchWorkspaceFile } = require('./sourcemap');

const VITE_URL = 'http://localhost:7473/src/components/ProductCard.jsx';
const viteCode = fs.readFileSync(path.join(__dirname, 'fixtures', 'vite-ProductCard.js'), 'utf8');
const stack = (frame) => [
  'Error: react-stack-top-frame',
  '    at exports.jsxDEV (http://localhost:7473/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=9668c741:196:25)',
  `    at ProductCard (${frame})`,
  '    at Object.react_stack_bottom_frame (http://localhost:7473/node_modules/.vite/deps/react-dom_client.js?v=cd39d66f:14132:12)',
].join('\n');

test('parseFrame takes the first frame outside node_modules', () => {
  assert.deepStrictEqual(parseFrame(stack(VITE_URL + ':34:20')), { url: VITE_URL, line: 34, column: 20 });
});

test('parseFrame keeps a query string on the module url', () => {
  assert.deepStrictEqual(parseFrame(stack(VITE_URL + '?t=123:5:3')), { url: VITE_URL + '?t=123', line: 5, column: 3 });
});

test('parseFrame ignores frames that are not on this machine', () => {
  assert.strictEqual(parseFrame(stack('https://evil.example/src/a.jsx:1:1')), null);
});

test('parseFrame returns null for no stack or webpack-internal frames', () => {
  assert.strictEqual(parseFrame(''), null);
  assert.strictEqual(parseFrame(undefined), null);
  assert.strictEqual(parseFrame(stack('webpack-internal:///(app-pages-browser)/./src/app/page.tsx:12:9')), null);
});

test('findSourceMap reads an inline base64 map', () => {
  const found = findSourceMap(viteCode, VITE_URL);
  assert.deepStrictEqual(found.map.sources, ['ProductCard.jsx']);
});

test('findSourceMap resolves an external map on the same origin', () => {
  assert.deepStrictEqual(findSourceMap('x()\n//# sourceMappingURL=page.js.map', 'http://localhost:7473/_next/static/chunks/page.js'), { url: 'http://localhost:7473/_next/static/chunks/page.js.map' });
});

test('findSourceMap refuses an external map on another host', () => {
  assert.strictEqual(findSourceMap('//# sourceMappingURL=https://evil.example/a.map', VITE_URL), null);
  assert.strictEqual(findSourceMap('no map here', VITE_URL), null);
});

test('originalPosition maps real Vite output back to the JSX line', () => {
  const { map } = findSourceMap(viteCode, VITE_URL);
  assert.strictEqual(originalPosition(map, 34, 20).line, 10); // <button>
  assert.strictEqual(originalPosition(map, 5, 25).line, 5); // <article>
  assert.strictEqual(originalPosition(map, 16, 20).line, 7); // <h3>
  assert.strictEqual(originalPosition(map, 34, 20).source, 'ProductCard.jsx');
});

test('originalPosition returns null past the end of the map', () => {
  const { map } = findSourceMap(viteCode, VITE_URL);
  assert.strictEqual(originalPosition(map, 9999, 1), null);
});

test('originalPosition follows sections in an index map', () => {
  const map = { sections: [
    { offset: { line: 0, column: 0 }, map: { sources: ['a.js'], mappings: 'AAAA' } },
    { offset: { line: 10, column: 0 }, map: { sources: ['b.js'], mappings: 'AAAA' } },
  ] };
  assert.deepStrictEqual(originalPosition(map, 11, 1), { source: 'b.js', sourceRoot: '', line: 1, column: 1 });
  assert.strictEqual(originalPosition(map, 1, 1).source, 'a.js');
});

test('sourcePath resolves relative sources against the map url', () => {
  assert.strictEqual(sourcePath('ProductCard.jsx', undefined, VITE_URL), 'src/components/ProductCard.jsx');
  assert.strictEqual(sourcePath('../legacy/Badge.jsx', '', VITE_URL), 'src/legacy/Badge.jsx');
});

test('sourcePath strips bundler schemes', () => {
  assert.strictEqual(sourcePath('webpack://_N_E/./src/app/page.tsx', '', 'http://localhost:7473/a.map'), '_N_E/src/app/page.tsx');
  assert.strictEqual(sourcePath('turbopack:///[project]/src/app/page.tsx', '', 'http://localhost:7473/a.map'), '[project]/src/app/page.tsx');
  assert.strictEqual(sourcePath('file:///D:/app/src/a.tsx', '', 'http://localhost:7473/a.map'), 'D:/app/src/a.tsx');
});

test('matchWorkspaceFile drops leading segments until a file matches', () => {
  const files = ['D:\\ws\\playground\\src\\components\\Badge.jsx', 'D:\\ws\\playground\\src\\legacy\\Badge.jsx'];
  assert.deepStrictEqual(matchWorkspaceFile('src/components/Badge.jsx', files), [files[0]]);
  assert.deepStrictEqual(matchWorkspaceFile('[project]/src/legacy/Badge.jsx', files), [files[1]]);
  assert.deepStrictEqual(matchWorkspaceFile('src/other/Nope.jsx', files), []);
});

test('matchWorkspaceFile returns every file when the path is ambiguous', () => {
  const files = ['/ws/app-a/src/App.jsx', '/ws/app-b/src/App.jsx'];
  assert.deepStrictEqual(matchWorkspaceFile('src/App.jsx', files), files);
});

test('matchWorkspaceFile is case-insensitive and ignores slash style', () => {
  assert.deepStrictEqual(matchWorkspaceFile('SRC/App.jsx', ['C:\\ws\\src\\app.jsx']), ['C:\\ws\\src\\app.jsx']);
});
