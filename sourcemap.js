// Turns React 19's element creation stack into a file and line in the workspace.
// Pure logic, no vscode import, so sourcemap.test.js runs under plain node.
const { isAllowedOrigin } = require('./core');

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// The first frame after React's own (node_modules) frames is the JSX call in the app.
// shortcut: only http frames, so Next.js webpack-internal:// frames fall back to the name search; add eval source maps if users ask.
function parseFrame(stack) {
  if (typeof stack !== 'string') return null;
  for (const line of stack.split('\n').slice(1)) {
    const m = line.match(/(https?:\/\/[^\s()]+):(\d+):(\d+)\)?\s*$/);
    if (!m || m[1].includes('/node_modules/')) continue;
    let origin;
    try {
      origin = new URL(m[1]).origin;
    } catch {
      continue;
    }
    if (!isAllowedOrigin(origin)) continue;
    return { url: m[1], line: Number(m[2]), column: Number(m[3]) };
  }
  return null;
}

function findSourceMap(code, moduleUrl) {
  const refs = [...String(code).matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)];
  const ref = refs.length && refs[refs.length - 1][1];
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
  for (let i = 0; i < parts.length; i++) {
    const suffix = parts.slice(i).join('/');
    const hits = files.filter((_, j) => normed[j] === suffix || normed[j].endsWith('/' + suffix));
    if (hits.length) return hits;
  }
  return [];
}

module.exports = { parseFrame, findSourceMap, originalPosition, sourcePath, matchWorkspaceFile };
