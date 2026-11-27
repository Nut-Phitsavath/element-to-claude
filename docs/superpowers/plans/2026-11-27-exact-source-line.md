# Exact source line for picks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Alt+click opens the exact JSX line of the picked element; click mentions that source line in Claude plus the .md snapshot.

**Architecture:** picker.js sends React 19's `fiber._debugStack.stack`. New pure module `sourcemap.js` parses the first app frame, decodes the module's source map (inline or external, fetched from the loopback dev server) and maps it to a workspace file. extension.js uses it in openCode and mention, falling back to today's component-name search.

**Tech Stack:** plain Node (no new deps), node:test, VS Code API.

**Spec:** approved in chat 2026-11-27 (approach A).

## Global Constraints
- No new runtime dependencies. No change needed in the user's project.
- Only loopback http(s) URLs are ever fetched (the stack comes from the page: trust boundary).
- Any failure falls back to the current name search; never breaks a pick.

## Review Focus
- Stack from a non-loopback URL: ignored, no fetch.
- Source map missing or unparsable: fallback, no error toast.
- Same relative path in two workspace folders (e.g. two apps): quick pick.
- Source file already open in the editor: mention must not close the user's tab.
- Next.js webpack-internal frames: fallback (documented shortcut).

### Task 1: sourcemap.js (pure)
Files: create `sourcemap.js`, `sourcemap.test.js`, fixture `fixtures/vite-ProductCard.js` (real Vite output); add to npm test.
Produces: `parseFrame(stack) -> {url,line,column}|null`, `findSourceMap(code, moduleUrl) -> {map}|{url}|null`, `originalPosition(map, line, column) -> {source,line,column}|null` (1-based), `sourcePath(source, sourceRoot, mapUrl) -> string`, `matchWorkspaceFile(path, files) -> string[]`.
Tests: fixture frames 34:20 -> line 10, 5:25 -> line 5, 16:20 -> line 7; node_modules and non-loopback frames skipped; webpack:// and turbopack sources stripped; suffix match prefers longest unique suffix.

### Task 2: picker + parsePick carry the stack
picker.js reactInfo returns `stack: fiber._debugStack?.stack || ''`; core.parsePick keeps `stack` (clip 4000). Test in core.test.js.

### Task 3: extension uses it
`resolveSource(pick) -> {file,line,column}|null` in extension.js; openCode opens at that position; mention sends `@file#Lline` then the .md; source tab closed only if it was not open before. Verify: npm test, then F5 on playground.
