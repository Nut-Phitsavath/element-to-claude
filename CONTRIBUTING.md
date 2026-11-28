# Contributing

## How it works

The extension runs a small local server (a proxy) in front of your dev server and adds `picker.js` to each HTML page on the way through. When you click, the picker reads the framework's dev-mode data, the stylesheet rules that match the element and its short text, then posts them to the extension's own local server (`server.js`). The extension finds the source: on React 19 it reads the element's creation stack and maps it back through the dev server's source maps (`sourcemap.js`; for Next.js Server Components, through Next's compiled files in `.next`). It then @-mentions those lines in Claude Code, or opens them for Alt+click. Pure logic lives in `core.js`, so most of it is testable without VS Code.

## Try it while you develop

1. `cd playground && npm install && npm run dev` (serves on port 5173).
2. Open this folder in VS Code or Cursor and press **F5**. A second window opens with the extension loaded.
3. In that window, click **Element to Claude** in the bottom bar and work through the checklist on the page.

## Tests

- `npm test`: unit tests, plain Node.
- `npm run test:e2e`: opens the Vite playground and a Next.js app (`playground-next/`) in headless Chrome through the real proxy and picker, clicks elements, and checks each pick down to its source line. Needs Chrome (or `CHROME_PATH`) and `npm install` in both playground folders; about 30 seconds. A `next dev` already running for `playground-next/` is reused.

## Demo GIF

`docs/demo.gif` is the browser clip from `npm run demo:gif` (written to `docs/demo-browser.gif`; needs the playground running, Chrome and ffmpeg), followed by two screen recordings in Cursor: the pick landing in Claude Code, and the Alt+click list opening a CSS value.

## Release

Bump the version in `package.json` and add a line to `CHANGELOG.md`, then:

```sh
npm test
npm run package                 # builds element-to-claude-<version>.vsix
npm run publish:vscode          # VS Code Marketplace
npx ovsx publish element-to-claude-<version>.vsix -p <token>   # Open VSX (Cursor and other VS Code forks)
```

To try a build locally: `code --install-extension element-to-claude-<version>.vsix` (or `cursor --install-extension …`), then **Developer: Reload Window**.
