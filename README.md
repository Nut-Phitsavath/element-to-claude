# Element to Claude

Click an element on your localhost page and it becomes an @-mention in the Claude Code chat panel, together with the source line that rendered it. Works in VS Code and Cursor. Your project files don't change.

![Hover an element to see its React component, press ↑ to pick the parent, click to @-mention it in Claude Code](docs/demo.gif)

## What you need

- The [Claude Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code) extension.
- A dev server on localhost, over http or https.

## Use it

1. Run your dev server as usual, for example `npm run dev`.
2. Click **Element to Claude** in the bottom bar. Your site opens at a new address, such as `localhost:5300` for a server on port 3000.
3. Picking is already on. Hover to highlight, then click. Claude gets @-mentions of the source line that rendered the element and of the CSS rule that styles it, for example `ProductCard.jsx#8` and `index.css#23`.
4. To pick again, click **Pick for Claude** at the bottom right, or click inside the page and press **Alt+Shift+X** (Option+Shift+X on a Mac).
5. **Shift+click** to pick several. **Esc** stops picking.
6. Hit a child when you wanted its container? Press **↑** (or hold **Alt** and scroll up) to move the highlight to the parent, **↓** to go back, then click.
7. **Alt+click** is for small changes you make yourself, without the chat. It lists the element's text (first, so Enter picks it), each value of its CSS rule (`background: #1f1f1f`, `color: #fff`…) and the code around it. The one you choose opens centred and selected, ready to type over. With only one place to go, it opens straight away. **Alt+Shift+click** is a shortcut to just the CSS values.

Inside a shared component, the element's own line isn't where its text comes from. The "New" on a product card is written as `{children}` in `Badge.jsx`, but set as `tag="New"` in `App.jsx`. So the text entry in the Alt+click list goes to `New` in `App.jsx`, and the list also offers each place the component is used. A pick mentions the call site only when the clicked text was passed in there, so a request about looks stays at two mentions.

If something goes wrong, the **Element to Claude** channel in the Output panel shows what the picker did.

In Cursor, use this button and not Cursor's own add-to-chat button, which sends to Cursor's chat.

Nothing is written to your project, and no page content goes to Claude: a pick only @-mentions lines in files you already have, so Claude reads exactly those and nothing more.

With several editor windows open, the pick goes to the one you used last.

## How exact is the source line?

| Framework | Mention and Alt+click go to |
| --- | --- |
| React 19 (Vite; Next.js 15+ with Turbopack, Server and Client Components) | The JSX line of the element you clicked |
| React 18 | The JSX line of the element you clicked |
| React 19 on Next.js with webpack | The line where the component is declared |
| Svelte 4 and 5 | The template line of the element you clicked |
| Vue 3 | The component's `.vue` file |
| Anything else | The CSS rule if one is found; otherwise the picker says no source was found |

The CSS rule is found for plain CSS, Sass and Less files in the project, including the built CSS files Next.js serves, which are mapped back through their source maps. Tailwind, inline styles and CSS-in-JS are written in the JSX itself, so the source line already covers them.

## How it works

The extension runs a small local server (a proxy) in front of your dev server and adds the picker script to each page on the way through. When you click, the picker reads the element's HTML, key CSS values and the framework's dev-mode data, then sends them to the extension. The extension finds the source file: on React 19 it reads the element's creation stack and maps it back through the dev server's source maps. It then saves the pick and @-mentions it in Claude.

Safety:

- Both servers listen on 127.0.0.1 only, and they refuse requests whose Host is not localhost, which blocks DNS rebinding.
- Only pages served from localhost can send picks. Any other website gets a 403 before its request is read.
- Page content reaches Claude marked as data, not instructions.

The port changes, so anything the browser saved in local storage for `localhost:3000` isn't there on `localhost:5300`. A link or login redirect hardcoded to `localhost:3000` in the page leaves the picker address.

If the Claude panel can't be reached, for example after a Claude Code update changes its internal commands, the mentions (such as `@src/App.jsx:56`) are copied for you to paste.

## Test it while you develop

1. `cd playground && npm install && npm run dev` (serves on port 5173).
2. Open this folder in VS Code or Cursor and press **F5**. A second window opens on the playground with the extension loaded.
3. In that window, click **Element to Claude** in the bottom bar and work through the checklist on the page.

Unit tests: `npm test`. End-to-end tests: `npm run test:e2e` opens the Vite playground and a Next.js app (`playground-next/`) in headless Chrome through the real proxy and picker, clicks elements, and checks each pick down to its source line. It needs Chrome (or `CHROME_PATH`) and `npm install` in both playground folders, and takes about 30 seconds. A `next dev` you already have running for `playground-next/` is reused.

Demo GIF: `docs/demo.gif` is the browser clip from `npm run demo:gif` (written to `docs/demo-browser.gif`; needs the playground running, Chrome and ffmpeg) followed by a screen recording of the pick landing in Claude Code in Cursor.

## Release it

Bump the version in `package.json` and add a line to `CHANGELOG.md`, then:

```sh
npm test
npm run package                 # builds element-to-claude-<version>.vsix
npm run publish:vscode          # VS Code Marketplace, needs a publisher and a token
npx ovsx publish element-to-claude-<version>.vsix -p <token>   # Open VSX, where Cursor installs from
```

To try a build locally: `code --install-extension element-to-claude-<version>.vsix` (or `cursor --install-extension …`), then **Developer: Reload Window**.

## License

MIT
