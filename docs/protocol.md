# Gizmo bridge protocol

Everything the Studio plugin needs to do. You shouldn't have to open the TypeScript.

## The shape of it

```
  Claude  <--- MCP over stdio --->  Gizmo server  <--- WebSocket --->  Studio plugin
                                  (node, on your PC)                   (your Luau)
```

The server listens on `ws://127.0.0.1:8791`. Your plugin dials in — the server never
reaches out, so it doesn't care whether Studio is open.

**Your plugin owns the tools.** You write them in Luau with their own names, descriptions
and schemas, hand the list to the server when you connect, and they show up in Claude. The
server has no tools of its own and never needs editing to add one.

Every message both ways is one JSON object, [JSON-RPC 2.0](https://www.jsonrpc.org/specification)
shaped: `{jsonrpc, id, method, params}` going out, `{jsonrpc, id, result}` or
`{jsonrpc, id, error}` coming back.

## What the plugin has to do

1. Get the token in (once, by hand — see below).
2. Open a WebSocket to `ws://127.0.0.1:8791`.
3. Send `session/hello` with the token, protocol version, your place identity, and your tools.
4. Wait for `tool/call` messages and reply to each with the matching `id`.
5. Reconnect with backoff when the socket drops.

That's the whole job. Everything after step 4 — progress, revisions, re-registering — is
optional and can wait until the basics work.

## Getting the token in

The server writes a random token to `%USERPROFILE%\.gizmo\token` and reuses it forever.
Anything that connects with it can drive your place, so the socket won't talk without it.

**A Studio plugin can't read files**, so the token has to get there by hand once:

```
cd server
npm run token
```

Copy that, and store it with `plugin:SetSetting` so you only do this once per machine:

```lua
-- one-time, from a plugin toolbar button with a text box
plugin:SetSetting("GizmoToken", pastedToken)

-- every run after that
local token = plugin:GetSetting("GizmoToken")
```

If the token is missing or wrong the socket closes with code `1008`. Don't retry that in a
loop — it won't start working.

## Opening the socket

```lua
local HttpService = game:GetService("HttpService")

local client = HttpService:CreateWebStreamClient(Enum.WebStreamClientType.WebSocket, {
	Url = "ws://127.0.0.1:8791",
})
```

Three things that matter here:

- The type has to be `WebSocket`. `Send()` is a **no-op** on `SSE` and `RawStream`, so the
  other two can't reply to a tool call at all.
- There's a [cap of four live stream clients](https://create.roblox.com/docs/reference/engine/classes/HttpService#CreateWebStreamClient),
  measured to be four for each DataModel, shared by every plugin in it.
  `Close()` the old one before you reconnect or you'll run out.
- Don't add an `Origin` header. The server refuses any connection carrying one, because a
  webpage can reach localhost and a plugin never sends it.

You get four events: `Opened(statusCode, headers)`, `MessageReceived(message)`,
`Error(statusCode, message)`, `Closed()`.

## 1. `session/hello` — the handshake

Must be your **first** message, within 5 seconds of connecting, or the socket closes.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "session/hello",
  "params": {
    "token": "…the token you pasted…",
    "protocolVersion": 3,
    "sessionId": "b1e7…",
    "placeId": "1234567890",
    "placeName": "My Game",
    "tools": [],
    "revision": 1
  }
}
```

The server replies:

```json
{ "jsonrpc": "2.0", "id": 1, "result": { "ok": true, "protocolVersion": 3, "maxMessageBytes": 67108864, "parts": true } }
```

`maxMessageBytes` is the largest message this server takes. `parts` says it can be sent in pieces, which it must be past
8 MB on a WebSocket. Send the pieces in order, each as its own
frame: `part <name> <index> <count> <text>`, with a `name` of up to 32 letters and digits that no other unfinished message
uses, and `index` counting from 1. The texts joined are the message. An older server sends neither field and takes 8 MB.

**`protocolVersion` is required and must be `3`.** A mismatch is refused at the handshake
with an error naming both versions (`plugin speaks v2, this server speaks v3`) rather than
letting it turn into strange behaviour halfway through a session. Bump it in your plugin
when this doc's version changes.

**`sessionId` identifies this Studio window**, and it's what the server keys sessions on.
Generate one when your plugin loads and reuse it for every reconnect in that window:

```lua
local sessionId = HttpService:GenerateGUID(false)
```

Don't persist it with `plugin:SetSetting` — two Studio windows would share it and fight.
Keeping it per window is what lets you open the same place twice and have both show up.

Reconnecting with a `sessionId` that's already connected **replaces** the old session and
closes its socket with `4000`, so a plugin reload can't leave a zombie holding your tool
names.

`placeId` and `placeName` are for display and caching — how tools are named and grouped for
Claude. `placeId` must be a non-empty string; `tostring(game.PlaceId)` works, but an unsaved
place has a `PlaceId` of `0`. Gizmo derives an id from the file name for a local file, and falls back to a
GUID stored in `plugin:GetSetting` for a place that has neither.

## 2. Tool definitions

One entry per tool, in `hello` and in `tools/changed`:

```json
{
  "name": "insert_part",
  "description": "Inserts an anchored part at a world position.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "position": { "type": "array", "items": { "type": "number" }, "description": "x, y, z" }
    },
    "required": ["position"]
  },
  "outputSchema": {
    "type": "object",
    "properties": { "path": { "type": "string" } }
  },
  "tags": { "destructive": false, "idempotent": true },
  "timeoutMs": 60000
}
```

| Field | Rules |
|---|---|
| `name` | `[A-Za-z0-9_-]`, 1–64 chars, unique within your place |
| `description` | Non-empty. Claude reads this to decide when to use the tool — write it for a person |
| `inputSchema` | A JSON Schema object. Forwarded to Claude untouched and **not** enforced by the server |
| `outputSchema` | Optional JSON Schema for structured results. See `structuredContent` below |
| `tags` | Optional. What the tool does to the place — see the next section |
| `timeoutMs` | Optional. Overrides the 30s default for this one tool |

The server checks the envelope only. It never validates a tool's arguments — you're the
only thing that knows what valid means for your tool, so check them yourself and return an
error result when they're wrong.

A malformed entry rejects the **whole** registration, so nothing half-registers.

In Luau that definition is just a table:

```lua
{
	name = "insert_part",
	description = "Inserts an anchored part at a world position.",
	inputSchema = {
		type = "object",
		properties = {
			position = { type = "array", items = { type = "number" }, description = "x, y, z" },
		},
		required = { "position" },
	},
	tags = { idempotent = true },
}
```

## Tags — telling Claude what a tool does

All optional, all default to unset. They become MCP annotations, which clients use to decide
what to run freely and what to confirm first. Worth setting on anything that writes.

| Tag | Meaning |
|---|---|
| `title` | A friendlier display name than the tool's id |
| `readOnly` | The tool changes nothing. Safe to call whenever |
| `destructive` | It can destroy or overwrite existing work |
| `idempotent` | Running it twice with the same arguments is the same as running it once |
| `external` | It reaches outside the place — HTTP, the Creator Store, the filesystem |

```lua
tags = { title = "Insert Part", destructive = false, idempotent = true }
```

A misspelled tag is an error rather than being ignored, since a silently-dropped
`readonly` would be worse than a loud failure.

### `idempotent` also buys you retry safety

Tag a tool `idempotent` and the server adds a `retryKey` string argument to the schema
Claude sees, and remembers what each key returned for five minutes. If a call times out and
Claude retries with the same `retryKey`, it gets the first result back and **your tool
doesn't run again**.

You don't have to do anything for this — no `retryKey` handling in your Luau. It's just
there if the tool is tagged. Timeouts and dropped sessions are never cached, so a genuine
failure still retries for real.

## 3. `tool/call` — the server asks you to run something


```json
{ "jsonrpc": "2.0", "id": 42, "method": "tool/call",
  "params": { "name": "insert_part", "arguments": { "position": [0, 5, 0] }, "remainingMs": 899000 } }
```

`remainingMs` is how long the caller can still wait for it, whatever progress it reports. Don't start a call,
or a further step of one, once that has passed. An older server doesn't send it.

Reply with the **same `id`**:

```json
{ "jsonrpc": "2.0", "id": 42,
  "result": { "content": [{ "type": "text", "text": "Inserted Part at 0, 5, 0" }] } }
```

For a failure Claude should read and can react to — bad arguments, nothing selected, no
such instance — same shape with `isError`:

```json
{ "jsonrpc": "2.0", "id": 42,
  "result": { "content": [{ "type": "text", "text": "position needs 3 numbers" }], "isError": true } }
```

`isError: true` is almost always what you want. Claude sees the text and can correct itself.
A JSON-RPC `error` object works too but reads as a hard fault:

```json
{ "jsonrpc": "2.0", "id": 42, "error": { "code": -32602, "message": "position needs 3 numbers" } }
```

**Shorthand while prototyping:** any `result` that isn't a `{content: [...]}` object gets
wrapped in a text block for you, so `result = "done"` is fine.

If the tool declared an `outputSchema`, add `structuredContent` alongside the text:

```json
{ "jsonrpc": "2.0", "id": 42, "result": {
    "content": [{ "type": "text", "text": "Inserted Part at 0, 5, 0" }],
    "structuredContent": { "path": "Workspace.Part" } } }
```

Always send the text block too — some clients ignore structured output entirely. If you send
only `structuredContent`, the server fills the text in for you with its JSON.

`id` is a string that names one call for good: no connection or server process hands the same one out again. (An older
server counts from 1 on every connection.) Calls can overlap, so match on the `id`, and don't assume replies go out in
the order the calls came in. If a call takes longer than its timeout the server gives up on it; a late reply is
discarded, not misrouted.

### When the connection drops during a call

Only the plugin knows whether a call ran, so it remembers the last 50 by `id`, says `"remembersCalls": true` in
`session/hello`, and is asked. The server holds a dropped DataModel's open calls for a few seconds (`bridge/calls.ts`),
then sends each again with the same `id` and `"again"`:

| The plugin | answers with |
|---|---|
| finished it | the answer it gave; one over 64 KB isn't kept, so then with the fact that it ran |
| is running it | nothing yet: the answer comes when it's done, over whatever connection is open |
| never got it | what running it now gives |
| can't tell | that it may or may not have run |

Ids are `<process>-<number>`, numbered as calls are made. With `"again": "here"` this is the DataModel the call was sent
to, so an unknown id above the newest one forgotten from its process never got here. With `"again": true` the server isn't
sure of that, so only an id above the newest one that arrived from its process counts as new.

A plugin that doesn't say `remembersCalls` would run a call twice, so the server fails the call instead, saying it may or
may not have run. A call the server never sent is simply sent.

The bridge can go away as well. A session that shares it names each call itself (`asked: { id, again }` in `proxy/call`),
so it can ask through the next bridge, which waits up to 15 seconds for the window. That takes a bridge whose hello reply
says `keepsNames`.

## 4. `tool/progress` — say you're still working

A tool that takes a while should report progress. Two reasons: Claude sees it instead of
waiting blind, and **each progress message restarts that call's timeout**, so a long job
doesn't need a huge `timeoutMs` — it just needs to keep talking.

Send it as a notification (no `id` of its own) while the call is still running, with `id`
set to the **tool/call id** you're working on:

```json
{ "jsonrpc": "2.0", "method": "tool/progress",
  "params": { "id": 42, "progress": 3, "total": 10, "message": "welding parts" } }
```

`total` and `message` are optional. Progress for a call that already finished or timed out
is ignored.

A call can't be kept alive for ever: past `remainingMs` from its start it ends, progress or not.

### `tool/cancel` — the caller has stopped waiting

```json
{ "jsonrpc": "2.0", "method": "tool/cancel", "params": { "id": "9f2c41aa-7" } }
```

A notification, sent when the caller cancels or the call times out, before the caller hears of it. Don't start
the call if it hasn't begun: answer it without running it. Gizmo's plugin stops the code a tool runs with every thread it
started, and still runs what that code registered with `gizmo.OnEnd`; a loop that never yields can't hear it. Reply once
it has ended, even so. If it isn't running, send `tool/ended` with the same `params` instead. Until either comes, the
server counts it as running, and repeats the cancel after a reconnect in case it was lost.

## 5. `place/revision` — flag that the place moved

Keep a counter and bump it whenever your tools change the place. Send it either as a
notification:

```json
{ "jsonrpc": "2.0", "method": "place/revision", "params": { "revision": 7 } }
```

or, more simply, alongside a tool result:

```json
{ "jsonrpc": "2.0", "id": 42, "result": { "content": [ … ], "revision": 7 } }
```

When the number changes, the server appends a line to the next result Claude sees:

```
[the place changed — now at revision 7; earlier reads may be stale]
```

That's the whole feature — it stops Claude acting on instance paths it read before an edit
moved them. It only fires when the number actually changes, and a plugin that never sends
one never sees the line. Send a starting `revision` in `session/hello` so the first call
after connecting doesn't report a change that didn't happen.

## 6. `tools/changed` — re-register

Send this any time after the handshake to replace your **entire** tool list. It's a full
replacement, not a merge. Claude's tool list updates without a reconnect, which makes it the
hot-reload path while you're iterating.

```json
{ "jsonrpc": "2.0", "id": 7, "method": "tools/changed", "params": { "tools": [ /* full list */ ] } }
```

Omit `id` if you don't want a reply.

## 7. `role` and `test/*` — one plugin, several DataModels

The plugin doesn't only run in the edit DataModel. Studio loads it into a playtest's server and
into each test client too, so one Studio window opens several sessions on this bridge — the same
code, detecting its own role:

```lua
local role = if RunService:IsEdit() then "plugin" elseif RunService:IsServer() then "server" else "client"
```

A playtest session (a *peer*) sends that as `role`. The edit session leaves it out and defaults to
`"plugin"`. A test that is one DataModel wearing both hats sends `role: "server"` with
`alsoClient: true` and stands in as client 1 as well.

Only the edit session's tool list is advertised — a peer knows the same tools, and listing them
again would offer everything twice. What a peer gets instead is routing: a `tool/call` whose
arguments carry `"context": "server"` or `"client"` goes to that DataModel rather than to the edit
session. `context: "plugin"`, or no context at all, stays with the edit session.

### The playtest

The server keeps each window's playtest as one object with an id, a start time, its peers and, once
it's over, why it ended (`bridge/playtest.ts`). Everything about a playtest is a question to it. The
edit session drives it:

| method | params | result |
|---|---|---|
| `test/start` | `players` | `id`, or an error describing the one already running |
| `test/ended` | `id`, `reason?` | `ok`. The call that started the test has returned |
| `test/status` | — | `running`: its age and clients as text, absent when there isn't one |
| `test/await` | `clients`: how many, `named?`: which numbers | `ready`, `reason` when it isn't, and `player`, the client that a call naming none reaches. The playtest knows how long its DataModels may take |
| `test/stop` | — | once it's over: `problem` when it couldn't be ended |

A playtest is over when the last of its DataModels is gone. One that Gizmo started also waits for `test/ended`, because
Studio won't start another before then. From the moment its server is gone it is *closing*: nothing joins it, and
`test/*` first waits for the rest to go. So a `test/stop` that succeeds has left nothing behind, and a new test can start.

### How a playtest DataModel gets here

Studio links every playtest DataModel to the window that spawned it, over
[`PluginConnectionService`](https://create.roblox.com/docs/reference/engine/classes/PluginConnectionService). That link
says who the DataModel is and when it's gone. Over its own socket, the edit session passes on what crosses it, unread:

| frame | direction | meaning |
|---|---|---|
| `peer <number> +` | to the server | Studio linked a DataModel. Its plugin may not be running yet |
| `peer <number> socket <url>` | to the plugin | where the DataModel may open a socket of its own. It works once, until the DataModel says hello here instead |
| `peer <number> <frame>` | both | one frame of that DataModel's own conversation, JSON or a `part …` |
| `peer <number> -` | both | the DataModel is gone, or the server is done with it |

`number` is the window's own count, never reused. Each one is a connection of its own to everything above
(`bridge/links.ts`), and belongs to its window because it came through it. Its hello needs only `sessionId`, `role`,
`alsoClient?`, `player?`, `studioPlayer?`, `uptime?` and `remembersCalls?`: the token, place and tools are the window's.

A client's number is its own for the whole test. The hello reply gives it as `player`, and the client says it back in every
later hello. The first time that is the number Studio gave its player (`studioPlayer`), or, when another client has had
that one, one above the highest ever used. After each hello the server sends the window every number used
(`test/numbered`, `players`), and the window says them in its own hello, so the next connection or bridge gives none of them
to anyone new, whoever returns first. A call for a number reaches that client or nobody: it waits while the client may still
come, then says that it left and which ones are open. A call that names none reaches the lowest open number.

The conversation runs over the DataModel's own socket, which saves the edit window's frame: 6–10 ms there and back
instead of 13–14. The address stands in for a token, since only that link ever carries it. When Studio refuses the
socket, or it drops, the DataModel says hello over the link instead and stays there. Its session keeps its calls and its
place in the playtest meanwhile, because those end with the link and not with the socket.

A server that can do this says `relay: true` in the edit session's hello reply. With one that doesn't, `test/*` fails
in the plugin, naming the server as too old.

Between the two plugins, the edit session sends `up <greeting>` when it has a server and `down` when it doesn't. The
test side returns the greeting before its hello, so anything it sent to an earlier connection is told apart and dropped.

When the edit session disconnects its DataModels stay linked, and they all say hello again once it's back.
An edit session that reconnects mid-test sends the `testId` it was given and the `players` above, then each `peer <number> +`,
then `test/linked`. Until that one, a DataModel that hasn't been named may still be coming, so calls for it wait.

A Studio without the service can't be reached in a playtest, and the plugin says so.

### Plugins from before the links

They connect each DataModel by itself: clients over a WebSocket and the test server over HTTP. They send `linkId` (the
edit session's `sessionId`) and `testId` in `session/hello`, which they got from the test's arguments. One that knows
neither is refused with `-32003`, which it retries, and one of a playtest that's over with `-32002`. The hello reply
carries the `linkId` and `testId` to send when reconnecting.

`POST /peer/send` takes messages and `GET /peer/poll` brings the ones going the other way. `X-GIZMO-Session` names one
connection. When the hello reply says `batch: true`, one POST can carry several messages, one per line. Replies that are
ready come back in the POST's own response.

## 8. `tool/invoke` and `ctx/*` — tools calling tools, and shared state

Both of these exist because a timeline's contexts are separate DataModels. This server is the only
thing they all reach.

**`tool/invoke`** lets a running tool call another one, in any context:

```json
{
  "jsonrpc": "2.0",
  "id": 9,
  "method": "tool/invoke",
  "params": { "name": "get_tree", "arguments": { "root": "Workspace.Arena", "context": "plugin" }, "depth": 0, "remainingMs": 8200 }
}
```

`remainingMs` is what's left of the calling tool's own time. A server whose hello reply says `cancelInvoke: true` also
takes `tool/cancel { "id": 9 }` from the plugin, a notification naming the request, when that tool was cancelled or ran
out of time: it then cancels the tool it called. A plugin doesn't send it to a server that hasn't said so.

The server resolves the name against the **edit** session's tools (peers resolve through their
`linkId`), routes on `arguments.context` exactly as an MCP call would, and replies with
`{ "ok": true, "result": <tool result> }`. `depth` counts how deep the chain is; past 4 it's
refused as a loop. A call whose caller's connection drops is cancelled too. Internal tools — anything tagged
`internal` — are reachable here and never advertised to the MCP client.

**`ctx/*`** is the timeline's shared context, held per edit session:

| method | params | result |
|---|---|---|
| `ctx/set` | `key`, `value`, `from` | `seq` |
| `ctx/get` | `key` | `value` |
| `ctx/note` | `text` | `ok` |
| `ctx/clear` | — | `ok` |
| `ctx/snapshot` | — | `values`, `writes`, `notes` |

A write is broadcast to every session but its writer, whose reply carries its `seq` instead. `seq` only grows,
and says which of two writes is newer, because a writer can hear another's while its own is on the way. Values cross as JSON. The plugin sends `ctx/set` before its event's reply on the same connection, and
`ctx/note` as a notification, so neither holds an event up. The server records writes in arrival order. A
`ctx/clear` is broadcast to every session, whoever asked for it.

Luau table access cannot yield. Field reads use the local copy, which includes the calling
peer's own writes immediately. Use `ctx:Await` for a cross-peer dependency; it wakes on the broadcast.
A session that connects late is sent the same broadcasts it missed. The final assertion
reads `ctx/snapshot` after every context returns.

## 9. `source/drift` — the plugin asking the server

The one request that goes plugin to server. Studio can read its own scripts but not the disk; the
server can do both halves of the comparison, so the plugin sends what it has and gets back only the
disagreements.

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "source/drift",
  "params": {
    "root": ["ReplicatedStorage"],
    "scripts": [
      { "path": ["ReplicatedStorage", "Shared", "Hello"], "className": "ModuleScript", "hash": 1709500481 }
    ]
  }
}
```

`path` and `root` are lists of names, because a name can hold a dot. `root` is what the plugin looked
under, empty for the whole place, so files that belong elsewhere aren't reported missing.

`hash` is FNV-1a 32-bit over the source with CRLF normalised to LF and trailing whitespace stripped.
The server hashes the file the same way, so the two only differ when the content really does.

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "ok": true,
    "projectPath": "D:\\MyGame\\default.project.json",
    "drift": [
      { "path": "ReplicatedStorage.Shared.Hello", "file": "…/src/shared/Hello.luau", "problem": "differs" }
    ]
  }
}
```

`problem` is `differs`, `not on disk` (a script made in Studio that Rojo has nowhere to write), or
`not in studio` (a file that never synced). Paths Rojo doesn't manage are skipped entirely. Refused
with `-32600` when the server can't find a `default.project.json` — start it from the project
folder, or point `GIZMO_PROJECT` at one.

## 9b. `source/write` and `ledger/*` — the plugin asking the server to keep something

`source/write` writes a script's file on disk — the one Rojo syncs it from — so an applied fix lands
in the repo. Refused when the server can't see a Rojo project or Rojo has no file for that path
(a Studio-only script is Studio's business).

```json
{ "jsonrpc": "2.0", "id": 9, "method": "source/write",
  "params": { "path": ["ServerScriptService", "Combat"], "className": "ModuleScript", "source": "..." } }
```

The reply is `{ "file": "<absolute path>", "previous": "<what the file held before>" }`, so the
caller can put it back.

`ledger/read` and `ledger/write` keep a per-place JSON record under
`~/.gizmo/optimization/<placeId>.json` for the optimization pass — one object per script path.
`ledger/write` takes `{ "key": "<script path>", "entry": { ... } }` and merges the fields in
(stamping `updatedAt`); an absent `entry` deletes the key. Both reply with `{ placeId, entries }`,
and a write adds `existed`: whether the key was there before.

## 9c. `updates/*` — updates, by consent

After it accepts an edit session's hello, and whenever the plugin sends `updates/check {}`, the
server *reports* `updates/state { server, plugin, running, head, git }`: whether its git checkout
is behind upstream (`server: { from, to, commits }`, applied by `server/update-apply { commit }`,
which fast-forwards and rebuilds), whether the `Gizmo.rbxmx` bundled next to it differs from the
installed one (`plugin`, below), and the commit it's running vs. the one on disk. The old shape
of the plugin part, for reference:

```json
{ "jsonrpc": "2.0", "method": "plugin/update-available",
  "params": { "sha256": "<hex>", "destination": "<path>", "fresh": false, "bytes": 311993 } }
```

The plugin shows a button. When a person clicks it, the plugin sends the sha it was shown:

```json
{ "jsonrpc": "2.0", "id": 9, "method": "plugin/update-apply", "params": { "sha256": "<hex>" } }
```

The server re-reads the bundled file and writes it only if its sha still matches, replying
`{ "destination": "<path>" }`, or an `InvalidParams` error when the bytes changed since the offer,
nothing is pending, or the request didn't come from the edit session. See
[`plugin-updates.md`](plugin-updates.md).

## 9d. `bridge/ping` — an empty round trip

`bridge/ping {}` is answered with `{ "ok": true }` and does nothing else. Plugins that waited for a snippet's last
output by round trips ask for it; the current one doesn't (`src/plugin/Log/Settle.luau`).

## 10. `postProcess` — asking the server to finish a result

A tool result can carry a `postProcess` object alongside `content` for rendering, local files,
and Open Cloud uploads. The relay supports these kinds.

- `png` replays a Canvas recording into a PNG.
- `ui` draws a GUI from `rbxm` with `rur-native`, or from `nodes` with the built-in rasterizer. The
  plugin sends one of them: `ui/renderer {}` answers `{ drawsModels }`, which is false without
  `rur-native` and once it has failed. The built-in one can draw images mapped to a local PNG in `~/.gizmo/images/assets.json`.
- `gprx` writes base64 `data` to `~/.gizmo/profiles/<name>.gprx`.
- `file` writes base64 `data` to `~/.gizmo/files/<name>.<ext>` for supported data formats.
- `upload` publishes a PNG from `file` under `~/.gizmo/images` or from `pixels` as a Roblox
  Image asset and records the id in `assets.json`. Use `allowSmall` to permit a long side under 4096px.

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "content": [{ "type": "text", "text": "drew a 256x256 image" }],
    "postProcess": { "kind": "png", "name": "health-bar", "width": 256, "height": 256, "ops": [] }
  }
}
```

The server carries it out, appends a line of text saying what happened, and strips the directive —
the MCP client never sees it. When the job produced an image it's also appended as an MCP
`{ "type": "image", "data": <base64>, "mimeType": "image/png" }` block (skipped past 1.5 MB), so
the caller sees the picture in the same reply as the text without opening the file. An unrecognised `kind` says so in that line rather than failing the
call. This happens on every path a result takes out of the plugin, including a result travelling
back through `tool/invoke`, so a snippet gets its file whichever side asked for the tool.

### `post/process` — the same thing, without a result to ride on

A timeline event isn't a tool call, so it has nowhere to put a directive. Plugin to server:

```json
{ "jsonrpc": "2.0", "id": 7, "method": "post/process",
  "params": { "kind": "png", "name": "health-bar", "width": 256, "height": 256, "ops": [] } }
```

The reply is `{ "outcome": "[wrote the image to ...]" }` — the same line that would have been
appended to a tool result. Any session may call it, so an image drawn on a test client is written
by the same server that wrote one drawn in Studio.

Deliberately narrow: these two are the only places the relay acts on content instead of passing it
through.

## Luau gotchas

**Every schema needs `type = "object"` at its root.** MCP requires it. The server checks at
registration and refuses the whole list with a message naming the tool, because a bad schema
that slips through breaks the tool list for *every* tool, not just the bad one.

```lua
-- refused: "tools[0].inputSchema needs type: \"object\" at its root"
inputSchema = { properties = { text = { type = "string" } } }

-- fine
inputSchema = { type = "object", properties = { text = { type = "string" } } }

-- fine, for a tool that takes no arguments
inputSchema = { type = "object" }
```

**Empty tables encode as `[]`, not `{}`.** `HttpService:JSONEncode({})` gives you an array,
which isn't a valid schema. The server unpicks the two places this actually happens — a
wholly empty `inputSchema` becomes `{ type = "object" }`, and an empty `properties` is
dropped — so both of these work:

```lua
inputSchema = {}                                  -- becomes { type = "object" }
inputSchema = { type = "object", properties = {} } -- properties dropped
```

It can't fix a *nested* empty table, though, so don't write `properties = { opts = {} }` —
give every nested schema a `type` too.

**`required` is a list.** `required = { "position" }` encodes as `["position"]`, which is
right. A single string won't work.

**Decode gives you numbers.** `msg.id` comes back as a Luau number; send it straight back as
`id` and it round-trips fine.

**Guard your handler.** An error thrown inside `MessageReceived` kills that callback, not the
socket, and the server sits waiting until the call times out. `pcall` your tool and turn a
failure into an `isError` result.

## Reply reference

| Code | Meaning |
|---|---|
| `-32700` | Message wasn't valid JSON |
| `-32600` | Wrong message for the current state (a second `session/hello`, say) |
| `-32601` | Unknown method |
| `-32602` | Bad params — malformed tool definition, bad arguments |
| `-32603` | Internal error |
| `-32000` | Unauthorized — bad token |
| `-32001` | Timeout — you didn't answer in time |
| `-32002` | Session closed mid-call |
| `-32003` | No session for that place |
| `-32004` | Unsupported `protocolVersion` |

| Close code | Meaning | Retry? |
|---|---|---|
| `1001` | The bridge was asked to stop. Only the connection that sent `bridge/stop` sees it; others just drop | Yes |
| `1008` | Bad token, bad handshake, wrong version, or non-JSON | **No** — fix it first |
| `1009` | A single frame went over the size cap (8MB, `GIZMO_MAX_MESSAGE_MB`) | No — send it in parts |
| `4000` | Superseded by a newer connection for the same `sessionId` | No, that's the new one's job |
| anything else | Server stopped, network blip | Yes, with backoff |

## Reconnecting

Yours to handle — the server never dials out.

**You can't read any of those close codes.** `WebStreamClient.Closed` fires with no arguments at
all, so the table above describes what the server sent, not what your plugin can see. Only
`Error(statusCode, message)` carries anything, and that's for failures while connecting.

A bad token, version or tool list is also refused with an error reply to your `session/hello`, before the close. So go by
that reply:

- **Refused by a reply** — a configuration problem. Stop, say why, and make the user act. Retrying won't start working.
- **Closed without one** — the server stopped, restarted or isn't there yet. Retry with backoff, and don't give up.

A supersede (`4000`) arrives after a good handshake, so two Studio windows sharing a `sessionId` take it from each other
again and again. Let the backoff keep growing while connections drop within a few seconds, and start it over only after
one has lasted.

Generate the `sessionId` per window and never persist it and this stays theoretical — it's only
reachable when two windows genuinely share one.

While you're disconnected your tools disappear from Claude's list. The server still caches
your last registered list to `%USERPROFILE%\.gizmo\tools.json`, and setting
`GIZMO_LIST_OFFLINE=1` makes it keep listing closed places — marked `[place not open in
Studio]`, and calling one returns an error telling Claude to open it.

That's off by default because a remembered place counts toward the naming rule below, so
listing closed places renames every tool as soon as the server has ever seen a second one.

## What Claude sees

With one place known, tool names pass through bare — `insert_part`. With two or more, they
get namespaced by sanitized place name (`My_Game__insert_part`), plus a 4-char suffix when
two of them would collide — either two places sharing a name, or the same place open in two
Studio windows (`My_Game_a3f1__insert_part`).

Only places that are actually connected count, so opening one place at a time keeps bare
names. (With `GIZMO_LIST_OFFLINE=1`, remembered places count too.)

Your side never deals with any of this. You always send and receive the bare name.

In Code Mode and hybrid mode Claude names a window by its handle instead (`My_Game_a3f1`), which comes
from the `sessionId`, so it means the same window whatever else is open. For 3.5 seconds after a window's
socket drops, calls meant for it wait for the same `sessionId` to say hello again.

## Libraries that come with a call

A call to `run_luau` or `timeline_part` can carry `_libs` (`{ Name = { hash, source } }`) and `_libsDeleted`
(a list of names). Store them before doing anything else, and put `libsSynced = true` at the top level of
the result, next to `content`, even when the call then fails. Until a reply says so they are sent again.

## Driving your plugin without Claude

`npm run probe` starts the server and gives you a prompt that does what Claude would —
`list` to see what registered, `call <tool> <json>` to run one. It prints the server's logs
alongside, so a rejected handshake or a bad tool definition shows up immediately with its
reason.

```
gizmo> call insert_part {"position": [0, 5, 0]}
  progress 1/3 finding space
  Inserted Part at 0, 5, 0
  ok in 412ms
```

Use it to get your plugin working before wiring Claude up at all. `npm run inspect` is the
same thing with the official MCP Inspector GUI.

## Testing without Studio

[`server/scripts/fake-plugin.mjs`](../server/scripts/fake-plugin.mjs) is a ~60-line Node
client that does everything above — connect, handshake, register `echo`, answer calls. If
anything here is ambiguous, that file is the executable version of it.

```
cd server
npm start                  # terminal 1
npm run fake-plugin        # terminal 2 — prints every message both ways
```

Watching its `->` / `<-` log is the fastest way to see the exact byte-level conversation your
plugin needs to reproduce.
