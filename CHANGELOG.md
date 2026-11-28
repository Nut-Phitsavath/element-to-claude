# Changelog

## 0.9.0

- Pick the parent: while hovering, ↑ or Alt+scroll up moves the highlight to the containing element, ↓ or Alt+scroll down goes back. Click or Alt+click then uses that level.

## 0.8.0

- Next.js (Turbopack): exact source lines for Server Components, read from Next's compiled files on disk, and for Client Components, past the React code Next bundles under other names. Before, both fell back to the component-name search.
- Next.js CSS: a rule in the built CSS file is mapped back to `globals.css` (or whichever stylesheet it came from).

## 0.7.0

- Alt+click inside a shared component lists where it is used, so the badge's "New" leads to `tag="New"` in `App.jsx`, not only to `Badge.jsx`. React 19.
- A pick also mentions that outermost call site, so Claude can change an element's text or props straight away.

## 0.6.0

- A pick no longer writes files to your project. It mentions the source line and the CSS rule that styles the element, both files you already have.
- Alt+Shift+click opens the CSS rule behind an element, such as `.over` in `index.css`.
- New setting, Include Details (off by default): also sends the element's HTML, text and final CSS values, from a file in the extension's own storage.

## 0.5.0

- Vue and Svelte: picks name the component file, and Svelte picks the exact template line.
- React 18: Alt+click opens the exact JSX line, not just the component.
- HTTPS dev servers work, including ones with self-signed certificates.
- If the Claude panel can't be reached, the pick is still saved and its @-mention is copied for you to paste.
- Picks older than a week are deleted from `.element-picks/` when the editor starts.
- The status bar button only shows in projects with a `package.json`.
- Faster repeat picks in large projects: source files are read once and kept up to date.
- The picker still loads when another app holds port 5199.

## 0.4.0

- React 19: picks and Alt+click use the exact JSX line, found through React's debug stack and the dev server's source maps.

## 0.3.0

- First public build: pick an element on a localhost page and it becomes an @-mention in the Claude Code panel.
