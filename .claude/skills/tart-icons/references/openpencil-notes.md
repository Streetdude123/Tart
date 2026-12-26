# OpenPencil core: quirks

## Export

- A frame exports at its own size unless something sticks out of it: art past the edge or an outside stroke makes the picture larger. Keep art inside, as `icons.mjs` does with its 3% clear edge, or set `clipsContent = true`.
- Core gives an imported SVG a white frame. `icons.mjs` asks for a transparent one, and `index.mjs` clears it after `import_svg`.
- `rescale()` multiplies an existing `strokeWeight`. Set weights after rescaling.
- `appendChild` keeps page coordinates. Read a node's x/y before parenting it.
- White art on transparent looks blank in a viewer. Count opaque pixels with `decodePng` from `server/dist/image.js` before calling an export empty.
- When an icon looks off in the game, the label beside it may be what is wrong. Run `inspect_style context=client` on the neighbouring label before touching art.

## Changing `openpencil-headless/`

- Upstream `@open-pencil/mcp` relays to the desktop app's webview, so every call says "app is not connected" without the app. Core's tools are plain `execute(figma, args)` functions, so `index.mjs` serves the upstream definitions unchanged over an in-memory `.fig`. The CLI is no shortcut: `vectorPaths` wants absolute M/L/C/Q/Z with explicit letters, and Node refuses `openpencil.cmd` without a shell.
- `eval` needs `OPENPENCIL_MCP_EVAL=1`.
- `new_document` reads the committed `blank.fig`.
- What Tart takes from core is listed in `core.mjs`. A script elsewhere imports that by file URL, as `server/scripts/icons.mjs` does.
