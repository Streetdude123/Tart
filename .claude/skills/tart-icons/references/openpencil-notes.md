# OpenPencil core: quirks

## Export

- A transparent frame exports cropped to its content. Add an invisible rectangle (`opacity: 0` fill) the frame's size, as `icons.mjs` does. `clipsContent = true` is not the fix: clipping frames export opaque.
- Strokes on a frame edge grow the export (a 4096 plate came out 4192). Inset the art; `icons.mjs` keeps 3% clear.
- An SVG with several paths is flattened into one vector on import, which is why `fill-opacity` is lost.
- `rescale()` multiplies an existing `strokeWeight`. Set weights after rescaling.
- `appendChild` keeps page coordinates. Read a node's x/y before parenting it.
- Node ids renumber on save and reload. Look frames up by name after `save_file` + `open_file`.
- A contact sheet can come out all transparent or all white when ids renumber or a frame clips. Count opaque pixels with `decodePng` from `server/dist/image.js` before trusting a viewer.
- "The icon looks off" was once the number beside it: a default-valued rule never reached the client. Run `inspect_style context=client` on the neighbouring label before touching art.

## Changing `openpencil-headless/`

- Upstream `@open-pencil/mcp` relays to the desktop app's webview, so every call says "app is not connected" without the app. Core's tools are plain `execute(figma, args)` functions, so `index.mjs` serves the upstream definitions unchanged over an in-memory `.fig`. The CLI is no shortcut: `vectorPaths` wants absolute M/L/C/Q/Z with explicit letters, and Node refuses `openpencil.cmd` without a shell.
- `eval` needs `OPENPENCIL_MCP_EVAL=1`.
- `new SceneGraph()` has no page, so `new_document` reads the committed `blank.fig`. `.pen` is a different container.
- Importing core from a script on Windows needs file URLs (`pathToFileURL(require.resolve(...)).href`).
- Core 0.15.1's raster export fails on Windows (`ENOENT C:\C:\...canvaskit.wasm`). `patch-canvaskit.mjs` reapplies the fix on every install.
