const test = require('node:test');
const assert = require('node:assert');
const { isAllowedOrigin, isAllowedHost, parsePick, chooseTarget, cleanLogLine, findComponent, isProjectSource, parseSource, findRuleLine, findText, ruleDeclarations } = require('./core');

const valid = { url: 'http://localhost:3000/', selector: 'main > button.save', tag: 'button', components: ['SaveButton'], source: null };

test('only localhost pages may talk to the extension', () => {
  for (const o of ['http://localhost:3000', 'https://localhost', 'http://127.0.0.1:5173', 'http://[::1]:3000']) assert.ok(isAllowedOrigin(o), o);
  for (const o of ['https://evil.com', 'http://localhost.evil.com', 'http://evil.com/localhost', 'null', '', undefined]) assert.ok(!isAllowedOrigin(o), String(o));
});

test('a rebound DNS name in the Host header is rejected', () => {
  assert.ok(isAllowedHost('127.0.0.1:5199'));
  assert.ok(isAllowedHost('localhost:5199'));
  assert.ok(!isAllowedHost('evil.com:5199'));
  assert.ok(!isAllowedHost(undefined));
});

test('parsePick keeps known fields and drops the rest', () => {
  const p = parsePick({ ...valid, path: '../../secret' });
  assert.equal(p.tag, 'button');
  assert.equal(p.path, undefined);
});

test('parsePick keeps the React creation stack as a string, capped', () => {
  assert.equal(parsePick({ ...valid, stack: 'Error\n    at A (http://localhost:5173/a.jsx:1:1)' }).stack, 'Error\n    at A (http://localhost:5173/a.jsx:1:1)');
  assert.equal(parsePick({ ...valid, stack: 'x'.repeat(9000) }).stack.length, 4000);
  assert.equal(parsePick({ ...valid, stack: { evil: true } }).stack, '');
});

test('parsePick rejects a pick with no selector', () => {
  assert.throws(() => parsePick({ ...valid, selector: 42 }));
  assert.throws(() => parsePick(null));
});

test('parsePick ignores non-string components', () => {
  const p = parsePick({ ...valid, components: ['A', 3] });
  assert.deepEqual(p.components, ['A']);
});

test('a log line from a page stays on one short line', () => {
  assert.equal(cleanLogLine('picking\non'), 'picking on');
  assert.ok(cleanLogLine('x'.repeat(5000)).length <= 300);
  assert.equal(cleanLogLine(42), '');
});

test('the most recently focused window gets the pick', async () => {
  const times = { 5200: 500, 5201: 900 };
  assert.equal(await chooseTarget(5199, 100, [5199, 5200, 5201], async (p) => times[p]), 5201);
});

test('this window wins when it was focused last', async () => {
  assert.equal(await chooseTarget(5199, 1000, [5199, 5200], async () => 500), 5199);
});

test('a port nobody answers on is skipped', async () => {
  const probe = async () => { throw new Error('refused'); };
  assert.equal(await chooseTarget(5199, 0, [5199, 5200, 5201], probe), 5199);
});

test('findComponent gives the file and line for each way of declaring a component', () => {
  const forms = [
    'function Card() {}',
    'export function Card() {}',
    'export default function Card() {}',
    'export default async function Card() {}',
    'async function Card() {}',
    'const Card = () => null;',
    'export const Card: FC<Props> = () => null;',
    'const Card = memo(() => null);',
    'export class Card extends Component {}',
    '  function Card() {}',
  ];
  for (const form of forms) {
    const found = findComponent(['Card'], [{ path: 'a.tsx', text: `import x from 'x';\r\n\r\n${form}\r\n` }]);
    assert.deepEqual(found, { name: 'Card', matches: [{ path: 'a.tsx', line: 3 }] }, form);
  }
});

test('findComponent ignores places that only use the name', () => {
  const text = "import { Card } from './card';\nexport { Card };\nconst x = <Card />;\nconst y = Card;\nfunction CardList() {}\n// function Card\n";
  assert.equal(findComponent(['Card'], [{ path: 'a.tsx', text }]), null);
});

test('findComponent skips names not in the project and uses the next one out', () => {
  const files = [{ path: 'header.tsx', text: 'export function Header() {}' }, { path: 'layout.tsx', text: 'function SiteLayout() {}' }];
  assert.deepEqual(findComponent(['LinkComponent', 'Header', 'SiteLayout'], files), { name: 'Header', matches: [{ path: 'header.tsx', line: 1 }] });
});

test('findComponent returns every file that declares the name', () => {
  const files = [{ path: 'a/page.tsx', text: 'export default function Home() {}' }, { path: 'b/page.tsx', text: '\nexport default function Home() {}' }];
  assert.deepEqual(findComponent(['Home'], files).matches, [{ path: 'a/page.tsx', line: 1 }, { path: 'b/page.tsx', line: 2 }]);
});

test('findComponent treats names from the page as names, never as patterns', () => {
  const files = [{ path: 'a.tsx', text: 'function Card() {}' }];
  for (const hostile of ['.*', 'C.rd', '(', 'Card|x', 'Card\\b', '']) assert.equal(findComponent([hostile], files), null, hostile);
});

test('findComponent returns null with nothing to look for', () => {
  assert.equal(findComponent([], [{ path: 'a.tsx', text: 'function Card() {}' }]), null);
  assert.equal(findComponent(['Card'], []), null);
});

test('isProjectSource keeps your code and drops build output, whatever the build folder is called', () => {
  for (const p of ['components/Header.tsx', 'app/(site)/page.tsx', 'src/out-of-stock.tsx', 'app\\page.tsx']) assert.ok(isProjectSource(p), p);
  for (const p of ['.next/server/a.js', '.next-editor/dev/chunks/a.js', '.turbo/a.js', 'node_modules/next/a.js', 'packages/web/.next/a.js', 'packages\\web\\dist\\a.js', 'build/a.js', 'out/a.js']) assert.ok(!isProjectSource(p), p);
});

test('parseSource reads file, line and optional column, Windows paths included', () => {
  assert.deepEqual(parseSource('src/App.svelte:12:5'), { path: 'src/App.svelte', line: 12, column: 5 });
  assert.deepEqual(parseSource('C:\\app\\src\\Badge.jsx:3'), { path: 'C:\\app\\src\\Badge.jsx', line: 3, column: 1 });
  assert.deepEqual(parseSource('src/Card.vue'), { path: 'src/Card.vue', line: null, column: 1 });
  assert.equal(parseSource(''), null);
});

test('findRuleLine finds the rule a selector opens, not a list that only contains it', () => {
  const css = ['.stack { position: relative; }', '.under, .over { position: absolute; }', '.under { background: #fff; }', '.over { background: red; }', '', '@media (min-width: 600px) {', '  .card  >  p.price { color: blue }', '}'].join('\n');
  assert.equal(findRuleLine(css, '.over'), 4);
  assert.equal(findRuleLine(css, '.under, .over'), 2);
  assert.equal(findRuleLine(css, '.card > p.price'), 7);
  assert.equal(findRuleLine(css, '.missing'), null);
});

test('findRuleLine treats the selector as text, never as a pattern', () => {
  assert.equal(findRuleLine('a { }\n.x\:hover { }', '.*'), null);
  assert.equal(findRuleLine('.a+.b { }', '.a + .b'), 1);
});

test('parsePick keeps at most five stylesheet rules with string fields', () => {
  const rules = [...Array(7)].map((_, i) => ({ file: `/src/${i}.css`, selector: `.r${i}` })).concat([{ file: 1, selector: '.x' }]);
  const pick = parsePick({ ...valid, rules });
  assert.equal(pick.rules.length, 5);
  assert.deepEqual(pick.rules[0], { file: '/src/0.css', selector: '.r0', shared: false });
  assert.equal(parsePick({ ...valid, rules: [{ file: 'a.css', selector: 'button', shared: true }] }).rules[0].shared, true);
  assert.deepEqual(parsePick(valid).rules, []);
});

test('parsePick keeps at most three component call sites with string fields', () => {
  const owners = [...Array(5)].map((_, i) => ({ name: `C${i}`, stack: `Error\n at C${i}` })).concat([{ name: 'X', stack: 1 }]);
  const pick = parsePick({ ...valid, owners });
  assert.deepEqual(pick.owners.map((o) => o.name), ['C0', 'C1', 'C2']);
  assert.deepEqual(parsePick(valid).owners, []);
});

test('findText finds the text on the start line or within the span after it', () => {
  const src = ['<div>', '  <ProductCard', '    name="Iced latte"', '    tag="New"', '  />', '</div>', '<p>New</p>'].join('\n');
  assert.deepEqual(findText(src, 2, 'New'), { line: 4, column: 10, length: 3 });
  assert.deepEqual(findText(src, 2, 'New', 2), null);
  assert.equal(findText(src, 1, ''), null);
  assert.equal(findText(src, 1, 'Missing'), null);
});

test('ruleDeclarations lists each declaration with where its value starts', () => {
  const css = ['.a { color: red; }', '.badge { justify-self: start; background: #1f1f1f; color: #fff }'].join('\n');
  assert.deepEqual(ruleDeclarations(css, 2), [
    { prop: 'justify-self', value: 'start', line: 2, column: 24, length: 5 },
    { prop: 'background', value: '#1f1f1f', line: 2, column: 43, length: 7 },
    { prop: 'color', value: '#fff', line: 2, column: 59, length: 4 },
  ]);
});

test('ruleDeclarations handles multi-line rules, url(...), quotes, comments and nested rules', () => {
  const css = [
    '.card {',
    '  /* the frame */',
    '  background: url("a;b.png") no-repeat;',
    "  content: 'x}y';",
    '  &:hover { color: blue; }',
    '  padding: 16px',
    '}',
    '.next { color: red }',
  ].join('\n');
  assert.deepEqual(ruleDeclarations(css, 1).map((d) => `${d.prop}=${d.value}@${d.line}:${d.column}`), [
    'background=url("a;b.png") no-repeat@3:15',
    "content='x}y'@4:12",
    'padding=16px@6:12',
  ]);
  assert.deepEqual(ruleDeclarations('.x {}', 1), []);
});

test('parsePick keeps the text for the source search and each owner marks whether it passed that text in', () => {
  const pick = parsePick({ ...valid, text: 'New', owners: [{ name: 'Badge', stack: 'Error', hasText: true }, { name: 'Card', stack: 'Error', hasText: 'yes' }] });
  assert.equal(pick.text, 'New');
  assert.deepEqual(pick.owners.map((o) => o.hasText), [true, false]);
});
