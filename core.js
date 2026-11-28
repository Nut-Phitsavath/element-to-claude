// Pure logic, no vscode import, so core.test.js can run under plain node.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function isAllowedOrigin(origin) {
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

function isAllowedHost(host) {
  if (!host) return false;
  return LOOPBACK.has(host.replace(/:\d+$/, ''));
}

const clip = (v, max) => {
  if (typeof v !== 'string') return '';
  return v.length > max ? v.slice(0, max) + '\n... truncated' : v;
};
const oneLine = (v, max) => clip(v, max).replace(/\s+/g, ' ').trim();

function parsePick(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.selector !== 'string' || !raw.selector) {
    throw new Error('invalid pick');
  }
  return {
    url: oneLine(raw.url, 500),
    selector: oneLine(raw.selector, 1000),
    tag: oneLine(raw.tag, 40),
    components: (Array.isArray(raw.components) ? raw.components : []).filter((c) => typeof c === 'string').slice(0, 8).map((c) => oneLine(c, 80)),
    source: oneLine(raw.source, 300),
    // Only used to find the text in the source for Alt+click; it is never sent to Claude.
    text: oneLine(raw.text, 120),
    stack: typeof raw.stack === 'string' ? raw.stack.slice(0, 4000) : '',
    owners: (Array.isArray(raw.owners) ? raw.owners : [])
      .filter((o) => o && typeof o.name === 'string' && typeof o.stack === 'string')
      .slice(0, 3)
      .map((o) => ({ name: oneLine(o.name, 80), stack: o.stack.slice(0, 4000), hasText: o.hasText === true })),
    rules: (Array.isArray(raw.rules) ? raw.rules : [])
      .filter((r) => r && typeof r.file === 'string' && typeof r.selector === 'string')
      .slice(0, 5)
      .map((r) => ({ file: oneLine(r.file, 500), selector: oneLine(r.selector, 300), shared: r.shared === true })),
  };
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The line where a rule with exactly this selector starts in a stylesheet, or null.
// The selector must open the rule, so ".over" doesn't match the ".over" inside ".under, .over {".
function findRuleLine(css, selector) {
  const part = (p) => escapeRegExp(p.trim()).replace(/\s*(\\\+|>|~)\s*/g, '\\s*$1\\s*').replace(/\s+/g, '\\s+');
  const pattern = selector.split(',').map(part).join('\\s*,\\s*');
  const m = new RegExp(`(?:^|[}/;])[ \\t]*(${pattern})\\s*\\{`, 'm').exec(css);
  return m ? css.slice(0, m.index + m[0].indexOf(m[1])).split('\n').length : null;
}

const cleanLogLine = (v) => oneLine(v, 200);

// Asked from the extension, not the page: a page probing closed ports fills its console with errors.
async function chooseTarget(ownPort, ownFocusedAt, ports, probe) {
  let best = { port: ownPort, focusedAt: ownFocusedAt };
  const others = ports.filter((p) => p !== ownPort);
  const times = await Promise.all(others.map((p) => probe(p).catch(() => -1)));
  others.forEach((p, i) => {
    if (times[i] > best.focusedAt) best = { port: p, focusedAt: times[i] };
  });
  return best.port;
}

// The fallback when no exact line is known: finds where the component is declared, not the clicked element's line.
function findComponent(components, files) {
  for (const name of components) {
    // Names come from the page, so only plain identifiers may reach a RegExp.
    if (!/^[A-Za-z_]\w*$/.test(name)) continue;
    const declaration = new RegExp(`^[ \\t]*(?:export[ \\t]+)?(?:default[ \\t]+)?(?:async[ \\t]+)?(?:function|class|const|let|var)[ \\t]+${name}\\b`, 'm');
    const matches = [];
    for (const { path, text } of files) {
      const hit = declaration.exec(text);
      if (hit) matches.push({ path, line: text.slice(0, hit.index).split('\n').length });
    }
    if (matches.length) return { name, matches };
  }
  return null;
}

// Build folders can have any name (Next here writes to .next-editor), and their bundles declare the same components.
const isProjectSource = (relativePath) => !relativePath.split(/[\\/]/).some((part) => part.startsWith('.') || ['node_modules', 'dist', 'build', 'out'].includes(part));

// "src/App.svelte:12:5", "C:\app\Badge.jsx:3" or a bare "src/Card.vue" as the picker sends it, from React 18, Vue or Svelte.
function parseSource(source) {
  const m = /^(.+?)(?::(\d+)(?::(\d+))?)?$/.exec(source || '');
  return m ? { path: m[1], line: m[2] ? Number(m[2]) : null, column: Number(m[3] || 1) } : null;
}

// Where `text` is written in the source, searching `span` lines from fromLine (1-based), as { line, column, length }.
// A JSX element or a call with its props can run over several lines, hence the span.
function findText(source, fromLine, text, span = 10) {
  if (!text) return null;
  const lines = source.split('\n');
  for (let i = Math.max(0, fromLine - 1); i < Math.min(lines.length, fromLine - 1 + span); i++) {
    const col = lines[i].indexOf(text);
    if (col >= 0) return { line: i + 1, column: col + 1, length: text.length };
  }
  return null;
}

// The declarations of the CSS rule that starts on `line` (1-based), each with where its value sits, so the value can be selected.
// Skips comments, nested rules and the ; or } inside quotes and url(...).
function ruleDeclarations(css, line) {
  let i = css.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
  i = css.indexOf('{', i);
  if (i < 0) return [];
  const at = (offset) => {
    const before = css.slice(0, offset).split('\n');
    return { line: before.length, column: before[before.length - 1].length + 1 };
  };
  const decls = [];
  let start = i + 1;
  let depth = 1;
  let quote = null;
  let parens = 0;
  const take = (end) => {
    const raw = css.slice(start, end);
    const colon = raw.indexOf(':');
    if (depth === 1 && colon > 0) {
      const prop = raw.slice(0, colon).replace(/\/\*[\s\S]*?\*\//g, '').trim();
      const valueRaw = raw.slice(colon + 1);
      const value = valueRaw.trim();
      if (prop && value && !/[{}]/.test(prop)) decls.push({ prop, value, ...at(start + colon + 1 + valueRaw.indexOf(value)), length: value.length });
    }
  };
  for (i += 1; i < css.length; i++) {
    const c = css[i];
    if (quote) {
      if (c === quote && css[i - 1] !== '\\') quote = null;
    } else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 1;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') parens++;
    else if (c === ')') parens--;
    else if (parens > 0) continue;
    else if (c === ';') {
      take(i);
      start = i + 1;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      if (depth === 1) {
        take(i);
        return decls;
      }
      depth--;
      start = i + 1;
    }
  }
  return decls;
}

module.exports = { isAllowedOrigin, isAllowedHost, parsePick, chooseTarget, cleanLogLine, findComponent, isProjectSource, parseSource, findRuleLine, findText, ruleDeclarations };
