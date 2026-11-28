# Changelog

## 1.0.1

- The listing now says this is an unofficial extension, not affiliated with Anthropic, and shows the README's shorter layout.

## 1.0.0

- First marketplace release. Tested on React 19 with Vite and on Next.js 16 (Turbopack, Server and Client Components). React 18, Vue and Svelte are early support.
- Security: the proxy refuses requests and live-reload connections from other websites. Before, it passed them on as if they came from the dev server itself, which switched off the dev server's own cross-site checks.
- A source path from outside the workspace no longer opens a different file that happens to have the same name.
- A stale build pointing past the end of an edited file opens the last line instead of showing a misleading error.
- The extension no longer follows redirects when it fetches source maps, and starting the picker again picks up a dev server that switched between http and https.

## 0.12.0

- Alt+click shows one list for every small change: the text first (Enter edits it), then each value of the CSS rule, then the code around the element. With one place to go it opens straight away. Alt+Shift+click stays as a shortcut to the CSS values.

## 0.11.1

- Every jump (Alt+click, Alt+Shift+click, the lists) centres the spot in the editor and flashes it for 1.5 seconds in the theme's find-match colours. The selection stays, so you can type straight away.

## 0.11.0

- Alt+click on text lands where that text is written, selected: `New` in `tag="New"`, or `Add to cart` in the button. Type, save, done, with no chat.
- Alt+Shift+click lists the CSS rule's values and selects the one you pick, ready to type over.
- A pick mentions a call site only when the clicked text was passed in there, so most picks are two mentions instead of three.
- To do this the picker reads the clicked element's text again (up to 120 characters), only to find it in your source. It is still never sent to Claude.

## 0.10.0

- Removed the Include Details setting and its snapshot file. A pick is only @-mentions of lines in your own files, which keeps the chat short. The page's HTML, text and computed styles are no longer collected at all.

## 0.9.2

- A CSS rule that doesn't name the element's own class or id, such as `input, select, button`, is labelled shared in the Alt+click list, since changing it restyles other elements too.

## 0.9.1

- The Alt+click list also offers the CSS rule that styles the element, next to the element and its call sites. Alt+Shift+click still opens the rule directly.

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
