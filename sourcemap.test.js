const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseFrame, parseFrames, findSourceMap, originalPosition, sourcePath, matchWorkspaceFile, positionFromStack, stylesheetSource } = require('./sourcemap');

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

test('matchWorkspaceFile never matches on the file name alone, so a file outside the workspace does not open a namesake', () => {
  const files = ['D:\\mono\\apps\\web\\components\\Button.tsx'];
  assert.deepStrictEqual(matchWorkspaceFile('packages/ui/src/Button.tsx', files), []);
  // A bare name from the page (a stylesheet linked as /styles.css) can still match.
  assert.deepStrictEqual(matchWorkspaceFile('styles.css', ['D:\\site\\styles.css']), ['D:\\site\\styles.css']);
});

test('matchWorkspaceFile returns every file when the path is ambiguous', () => {
  const files = ['/ws/app-a/src/App.jsx', '/ws/app-b/src/App.jsx'];
  assert.deepStrictEqual(matchWorkspaceFile('src/App.jsx', files), files);
});

test('matchWorkspaceFile is case-insensitive and ignores slash style', () => {
  assert.deepStrictEqual(matchWorkspaceFile('SRC/App.jsx', ['C:\\ws\\src\\app.jsx']), ['C:\\ws\\src\\app.jsx']);
});

// One-segment maps: line 1, column 1 of the generated file comes from line 1, column 1 of `source`.
const mapTo = (source) => JSON.stringify({ version: 3, sources: [source], mappings: 'AAAA' });
const withMap = (name) => `code\n//# sourceMappingURL=${name}.map`;

test('parseFrames reads Server Component frames as files on disk', () => {
  const stack = 'Error\n    at fakeJSXCallSite (http://localhost:3000/_next/static/chunks/node_modules_next_dist_compiled_x._.js:2093:21)\n    at Badge (about://React/Prerender/D:%5Capp%5C.next%5Cserver%5Cchunk.js?9:119:263)\n    at Home (http://localhost:3000/_next/static/chunks/src_app_page.js:5:7)';
  assert.deepEqual(parseFrames(stack), [
    { file: 'D:\\app\\.next\\server\\chunk.js', line: 119, column: 263 },
    { url: 'http://localhost:3000/_next/static/chunks/src_app_page.js', line: 5, column: 7 },
  ]);
  assert.deepEqual(parseFrame(stack), { url: 'http://localhost:3000/_next/static/chunks/src_app_page.js', line: 5, column: 7 });
});

test('positionFromStack skips frames that map into node_modules, as Next bundles React under other names', async () => {
  const files = { 'http://localhost:3000/react.js': withMap('react.js'), 'http://localhost:3000/react.js.map': mapTo('node_modules/react/jsx.js'), 'http://localhost:3000/app.js': withMap('app.js'), 'http://localhost:3000/app.js.map': mapTo('src/App.jsx') };
  const io = { fetchText: async (u) => files[u], readFile: async () => '', canRead: () => false };
  const stack = 'Error\n    at jsxDEV (http://localhost:3000/react.js:1:1)\n    at App (http://localhost:3000/app.js:1:1)';
  assert.deepEqual(await positionFromStack(stack, io), { rel: 'src/App.jsx', line: 1, column: 1 });
});

test('positionFromStack reads a Server Component chunk and its map from disk, only where allowed', async () => {
  // Keyed by file name, so the test doesn't depend on how this OS spells the folder.
  const disk = { 'chunk.js': withMap('chunk.js'), 'chunk.js.map': mapTo('turbopack:///[project]/src/Badge.tsx') };
  const stack = 'Error\n    at Badge (about://React/Server/D:%5Capp%5C.next%5Cchunk.js?1:1:1)';
  const io = (canRead) => ({ fetchText: async () => '', readFile: async (f) => disk[path.basename(f.replace(/\\/g, '/'))], canRead });
  assert.deepEqual(await positionFromStack(stack, io(() => true)), { rel: '[project]/src/Badge.tsx', line: 1, column: 1 });
  assert.equal(await positionFromStack(stack, io(() => false)), null);
});

test('stylesheetSource maps a rule in built CSS back to its stylesheet', async () => {
  const files = { 'http://localhost:3000/c.css': '.a { color: red }\n/*# sourceMappingURL=c.css.map */', 'http://localhost:3000/c.css.map': mapTo('turbopack:///[project]/src/app/globals.css') };
  const io = { fetchText: async (u) => files[u] };
  assert.equal(await stylesheetSource('http://localhost:3000/c.css', '.a', io), '[project]/src/app/globals.css');
  assert.equal(await stylesheetSource('http://localhost:3000/c.css', '.missing', io), null);
  assert.equal(await stylesheetSource('https://evil.example/c.css', '.a', io), null);
});
