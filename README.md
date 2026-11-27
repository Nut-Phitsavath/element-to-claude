# Element to Claude

Click an element on your localhost page and it becomes an @-mention in the Claude Code chat panel in Cursor. Your project files don't change.

## Use it

1. Run your dev server as usual, for example `npm run dev`.
2. Click **Element to Claude** in Cursor's bottom bar. Your site opens at a new address, such as `localhost:5300` for a server on port 3000.
3. Picking is already on. Hover to highlight, then click. The mention appears in the Claude panel.
4. To pick again, click **Pick for Claude** at the bottom right, or click inside the page and press **Alt+Shift+X**.
5. **Shift+click** to pick several. **Esc** stops picking.
6. **Alt+click** opens the code instead of mentioning it. You land on the React component that rendered the element, not the element's own line. If several files declare that name, you choose from a list.

If something goes wrong, the **Element to Claude** channel in Cursor's Output panel shows what the picker did.

Use this button and not Cursor's own add-to-chat button, which sends to Cursor's chat.

Each pick is saved to `.element-picks/` in your project. That folder ignores itself in git and is safe to delete.

With several Cursor windows open, the pick goes to the one you used last.

## How it works

The extension runs a small local server in front of your dev server and adds the picker to each page on the way through. Only this machine can reach it, and only localhost pages can send picks.

The port changes, so anything the browser saved in local storage for `localhost:3000` isn't there on `localhost:5300`. A link or login redirect hardcoded to `localhost:3000` in the page leaves the picker address.

## Test it while you develop

1. `cd playground && npm install && npm run dev` (serves on port 5173).
2. Open this folder in VS Code or Cursor and press **F5**. A second window opens on the playground with the extension loaded.
3. In that window, click **Element to Claude** in the bottom bar and work through the checklist on the page.

## Change it

```
npm test
npx @vscode/vsce package --allow-missing-repository --skip-license
cursor --install-extension element-to-claude-<version>.vsix
```

Bump the version in `package.json` first, then run **Developer: Reload Window**.
