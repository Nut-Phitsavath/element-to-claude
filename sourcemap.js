// Turns React 19's element creation stack into a file and line in the workspace.
// Pure logic, no vscode import, so sourcemap.test.js runs under plain node.
const { pathToFileURL, fileURLToPath } = require('url');
const { isAllowedOrigin, findRuleLine } = require('./core');

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Every frame that could be the app's JSX, in stack order. http frames are modules the dev server serves.
// about://React/<env>/<path>?n frames are Server Components: the path is their compiled chunk on disk.
// Chunks named node_modules_* (Turbopack) or under /node_modules/ are skipped; React bundled under other names is
// caught later, because callers keep the first frame that maps into the project.
// shortcut: Next.js webpack-internal:// frames are not read, so webpack mode falls back to the name search; add eval source maps if users ask.
function parseFrames(stack) {
  if (typeof stack !== 'string') return [];
  const frames = [];
  for (const line of stack.split('\n').slice(1)) {
    const server = line.match(/about:\/\/React\/[^/]+\/([^?\s()]+)(?:\?\d+)?:(\d+):(\d+)\)?\s*$/);
    if (server) {
      try {
        frames.push({ file: decodeURIComponent(server[1]), line: Number(server[2]), column: Number(server[3]) });
      } catch {
        // A malformed escape: not a frame we can read.
      }
      continue;
    }
    const m = line.match(/(https?:\/\/[^\s()]+):(\d+):(\d+)\)?\s*$/);
    if (!m || /\/node_modules[/_]/.test(m[1])) continue;
    let origin;
    try {
      origin = new URL(m[1]).origin;
    } catch {
      continue;
    }
    if (!isAllowedOrigin(origin)) continue;
    frames.push({ url: m[1], line: Number(m[2]), column: Number(m[3]) });
  }
  return frames;
}

const parseFrame = (stack) => parseFrames(stack).find((f) => f.url) || null;

// The last sourceMappingURL in JavaScript (//# ...) or CSS (/*# ... */).
function sourceMapRef(code) {
  const refs = [...String(code).matchAll(/(?:\/\/|\/\*)[#@] sourceMappingURL=([^\s*]+)/g)];
  return refs.length ? refs[refs.length - 1][1] : null;
}

function findSourceMap(code, moduleUrl) {
  const ref = sourceMapRef(code);
  if (!ref) return null;
  try {
    if (ref.startsWith('data:')) {
      const comma = ref.indexOf(',');
      const body = ref.slice(comma + 1);
      const json = ref.slice(0, comma).endsWith(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body);
      return { map: JSON.parse(json) };
    }
    const u = new URL(ref, moduleUrl);
    return isAllowedOrigin(u.origin) ? { url: u.href } : null;
  } catch {
    return null;
  }
}

function decodeSegment(s) {
  const out = [];
  let value = 0;
  let shift = 0;
  for (const ch of s) {
    const d = B64.indexOf(ch);
    if (d < 0) throw new Error('bad mapping');
    value += (d & 31) << shift;
    if (d & 32) shift += 5;
    else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

// Segments of one generated line as [genCol, sourceIndex, sourceLine, sourceCol], all 0-based.
function mappingsForLine(mappings, lineIndex) {
  let src = 0;
  let srcLine = 0;
  let srcCol = 0;
  const lines = mappings.split(';');
  for (let i = 0; i < lines.length; i++) {
    const segs = [];
    let genCol = 0;
    for (const s of lines[i].split(',')) {
      if (!s) continue;
      const v = decodeSegment(s);
      genCol += v[0];
      if (v.length < 4) continue;
      src += v[1];
      srcLine += v[2];
      srcCol += v[3];
      segs.push([genCol, src, srcLine, srcCol]);
    }
    if (i === lineIndex) return segs;
  }
  return null;
}

// line and column are 1-based, as in a stack trace.
function originalPosition(map, line, column) {
  if (!map) return null;
  if (Array.isArray(map.sections)) {
    // Index maps (Turbopack): use the last section that starts at or before the position.
    const at = (o) => o.line < line - 1 || (o.line === line - 1 && o.column <= column - 1);
    const sec = map.sections.filter((s) => s.offset && at(s.offset)).pop();
    if (!sec) return null;
    const first = sec.offset.line === line - 1;
    return originalPosition(sec.map, line - sec.offset.line, first ? column - sec.offset.column : column);
  }
  if (typeof map.mappings !== 'string' || !Array.isArray(map.sources)) return null;
  const segs = mappingsForLine(map.mappings, line - 1);
  if (!segs || !segs.length) return null;
  const seg = segs.filter((s) => s[0] <= column - 1).pop() || segs[0];
  const source = map.sources[seg[1]];
  if (typeof source !== 'string') return null;
  return { source, sourceRoot: map.sourceRoot || '', line: seg[2] + 1, column: seg[3] + 1 };
}

// A path with '/' separators and no leading slash, to match against workspace files by suffix.
function sourcePath(source, sourceRoot, mapUrl) {
  const clean = (p) => p.split('/').filter((x) => x && x !== '.').join('/');
  if (/^[a-z]:[\\/]/i.test(source)) return clean(source.replace(/\\/g, '/'));
  if (source.startsWith('file:')) return clean(decodeURIComponent(new URL(source).pathname).replace(/^\/(?=[a-z]:)/i, ''));
  if (/^[a-z][\w+.-]*:/i.test(source)) return clean(source.replace(/^[a-z][\w+.-]*:\/*/i, ''));
  return clean(decodeURIComponent(new URL((sourceRoot || '') + source, mapUrl).pathname));
}

// Bundlers prefix sources with their own roots ("_N_E", "[project]"), so drop leading parts until a file matches.
function matchWorkspaceFile(srcPath, files) {
  const norm = (p) => p.replace(/\\/g, '/').toLowerCase();
  const normed = files.map(norm);
  const parts = norm(srcPath).split('/').filter(Boolean);
  // The bare file name alone is not enough when the path had folders: Button.tsx elsewhere in a monorepo is a different file.
  for (let i = 0; i < Math.max(1, parts.length - 1); i++) {
    const suffix = parts.slice(i).join('/');
    const hits = files.filter((_, j) => normed[j] === suffix || normed[j].endsWith('/' + suffix));
    if (hits.length) return hits;
  }
  return [];
}

function mapped(map, frame, mapUrl) {
  const pos = originalPosition(map, frame.line, frame.column);
  return pos && { rel: sourcePath(pos.source, pos.sourceRoot, mapUrl), line: pos.line, column: pos.column };
}

async function positionOverHttp(frame, { fetchText }) {
  const found = findSourceMap(await fetchText(frame.url), frame.url);
  if (!found) return null;
  const map = found.map || JSON.parse(await fetchText(found.url));
  return mapped(map, frame, found.url || frame.url);
}

// The path comes from the page, so canRead decides what may be opened (the extension allows only .next inside an open folder).
async function positionOnDisk(frame, { readFile, canRead }) {
  if (!canRead(frame.file)) return null;
  const code = await readFile(frame.file);
  const ref = sourceMapRef(code);
  const base = pathToFileURL(frame.file).href;
  if (ref && ref.startsWith('data:')) {
    const found = findSourceMap(code, base);
    return found && mapped(found.map, frame, base);
  }
  const mapFile = ref ? fileURLToPath(new URL(ref, base)) : `${frame.file}.map`;
  if (!canRead(mapFile)) return null;
  return mapped(JSON.parse(await readFile(mapFile)), frame, pathToFileURL(mapFile).href);
}

// Where the element's JSX ran, as { rel, line, column }. React's own frames come first, and bundlers can hide them in
// chunks without node_modules in the name, so each frame is mapped in turn until one lands outside node_modules.
async function positionFromStack(stack, io) {
  for (const frame of parseFrames(stack).slice(0, 6)) {
    try {
      const pos = frame.file ? await positionOnDisk(frame, io) : await positionOverHttp(frame, io);
      if (pos && !/(^|\/)node_modules\//.test(pos.rel)) return pos;
    } catch {
      // An unreadable module or map: try the next frame.
    }
  }
  return null;
}

// Next and other bundlers serve CSS as built files: the rule's line in the built file maps back to the stylesheet it came from.
async function stylesheetSource(url, selector, { fetchText }) {
  if (!isAllowedOrigin(new URL(url).origin)) return null;
  const css = await fetchText(url);
  const line = findRuleLine(css, selector);
  const found = line && findSourceMap(css, url);
  if (!found) return null;
  const pos = originalPosition(found.map || JSON.parse(await fetchText(found.url)), line, 1);
  return pos && sourcePath(pos.source, pos.sourceRoot, found.url || url);
}

module.exports = { parseFrame, parseFrames, findSourceMap, originalPosition, sourcePath, matchWorkspaceFile, positionFromStack, stylesheetSource };
