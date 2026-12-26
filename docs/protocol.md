# Tart bridge protocol

Everything the Studio plugin needs to do. You shouldn't have to open the TypeScript.

## The shape of it

```
  Claude  <--- MCP over stdio --->  Tart server  <--- WebSocket --->  Studio plugin
                                  (node, on your PC)                   (your Luau)
```

The server listens on `ws://127.0.0.1:8792`. Your plugin dials in — the server never
reaches out, so it doesn't care whether Studio is open.

**Your plugin owns the tools.** You write them in Luau with their own names, descriptions
and schemas, hand the list to the server when you connect, and they show up in Claude. The
server adds a few of its own (`status`, `query`, `define`, `libs`) and never needs editing to add yours.

Every message both ways is one JSON object, [JSON-RPC 2.0](https://www.jsonrpc.org/specification)
shaped: `{jsonrpc, id, method, params}` going out, `{jsonrpc, id, result}` or
`{jsonrpc, id, error}` coming back.

## What the plugin has to do

1. Get the token in (once, by hand — see below).
2. Open a WebSocket to `ws://127.0.0.1:8792`.
3. Send `session/hello` with the token, protocol version, your place identity, and your tools.
4. Wait for `tool/call` messages and reply to each with the matching `id`.
5. Reconnect with backoff when the socket drops.

That's the whole job. Everything after step 4 — progress, re-registering — is
optional and can wait until the basics work.

## Getting the token in

The server writes a random token to `%USERPROFILE%\.tart\token` and reuses it forever.
Anything that connects with it can drive your place, so the socket won't talk without it.

**A Studio plugin can't read files**, so the token has to get there by hand once:

```
cd server
npm run token
```

Copy that, and store it with `plugin:SetSetting` so you only do this once per machine:

```lua
-- one-time, from a plugin toolbar button with a text box
plugin:SetSetting("TartToken", pastedToken)

-- every run after that
local token = plugin:GetSetting("TartToken")
```

If the token is missing or wrong the socket closes with code `1008`. Don't retry that in a
loop — it won't start working.

## Opening the socket

```lua
local HttpService = game:GetService("HttpService")

local client = HttpService:CreateWebStreamClient(Enum.WebStreamClientType.WebSocket, {
	Url = "ws://127.0.0.1:8792",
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
    "protocolVersion": 6,
    "sessionId": "b1e7…",
    "placeId": "1234567890",
    "placeName": "My Game",
    "tools": []
  }
}
```

The server replies:

```json
{ "jsonrpc": "2.0", "id": 1, "result": { "ok": true, "protocolVersion": 6, "maxMessageBytes": 67108864 } }
```

`maxMessageBytes` is the largest message this server takes. Past 8 MB it must be sent in pieces. Send the pieces in order, each as its own
frame: `part <name> <index> <count> <text>`, with a `name` of up to 32 letters and digits that no other unfinished message
uses, and `index` counting from 1. The texts joined are the message. The server sends messages past 4 MB the same way.

**`protocolVersion` is required and must be `6`.** The plugin and the server ship together, so any other version is
refused at the handshake, with an error that names both and says to update both from the same clone. An edit window's
connection stays open after that error, for `updates/check` and the two `update-apply` methods only. The server refuses
anything else it sends. What this takes stays the same across versions; `server/src/protocol.ts` lists it.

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
place has a `PlaceId` of `0`. Tart derives an id from the file name for a local file, and falls back to a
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
| `example` | Optional. One line of usage that `tart.help` shows |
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
| `internal` | Other tools can call it, and Claude never sees it |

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
{ "jsonrpc": "2.0", "id": "9f2c41aa-7", "method": "tool/call",
  "params": { "name": "insert_part", "arguments": { "position": [0, 5, 0] }, "remainingMs": 899000 } }
```

`remainingMs` is how long the caller can still wait for it, whatever progress it reports. Don't start a call,
or a further step of one, once that has passed.

Reply with the **same `id`**:

```json
{ "jsonrpc": "2.0", "id": "9f2c41aa-7",
  "result": { "content": [{ "type": "text", "text": "Inserted Part at 0, 5, 0" }] } }
```

For a failure Claude should read and can react to — bad arguments, nothing selected, no
such instance — same shape with `isError`:

```json
{ "jsonrpc": "2.0", "id": "9f2c41aa-7",
  "result": { "content": [{ "type": "text", "text": "position needs 3 numbers" }], "isError": true } }
```

`isError: true` is almost always what you want. Claude sees the text and can correct itself.
A JSON-RPC `error` object works too but reads as a hard fault:

```json
{ "jsonrpc": "2.0", "id": "9f2c41aa-7", "error": { "code": -32602, "message": "position needs 3 numbers" } }
```

**Shorthand while prototyping:** any `result` that isn't a `{content: [...]}` object gets
wrapped in a text block for you, so `result = "done"` is fine.

If the tool declared an `outputSchema`, add `structuredContent` alongside the text:

```json
{ "jsonrpc": "2.0", "id": "9f2c41aa-7", "result": {
    "content": [{ "type": "text", "text": "Inserted Part at 0, 5, 0" }],
    "structuredContent": { "path": "Workspace.Part" } } }
```

Always send the text block too — some clients ignore structured output entirely. If you send
only `structuredContent`, the server fills the text in for you with its JSON.

`id` is a string that names one call for good: no connection or server process hands the same one out again. Calls can overlap, so match on the `id`, and don't assume replies go out in
the order the calls came in. If a call takes longer than its timeout the server gives up on it; a late reply is
discarded, not misrouted.

### When the connection drops during a call

Only the plugin knows whether a call ran, so it remembers the last 50 by `id`, and is
asked. The server holds a dropped DataModel's open calls for a few seconds (`bridge/calls.ts`),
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

A call the server never sent is simply sent.

The bridge can go away as well. A session that shares it names each call itself (`asked: { id, again }` in `proxy/call`),
so it can ask through the next bridge, which waits up to 15 seconds for the window.

## 4. `tool/progress` — say you're still working

A tool that takes a while should report progress. Two reasons: Claude sees it instead of
waiting blind, and **each progress message restarts that call's timeout**, so a long job
doesn't need a huge `timeoutMs` — it just needs to keep talking.

Send it as a notification (no `id` of its own) while the call is still running, with `id`
set to the **tool/call id** you're working on:

```json
{ "jsonrpc": "2.0", "method": "tool/progress",
  "params": { "id": "9f2c41aa-7", "progress": 3, "total": 10, "message": "welding parts" } }
```

`total` and `message` are optional. Progress for a call that already finished or timed out
is ignored.

A call can't be kept alive for ever: past `remainingMs` from its start it ends, progress or not.

### `tool/cancel` — the caller has stopped waiting

```json
{ "jsonrpc": "2.0", "method": "tool/cancel", "params": { "id": "9f2c41aa-7" } }
```

A notification, sent when the caller cancels or the call times out, before the caller hears of it. Don't start
the call if it hasn't begun: answer it without running it. Tart's plugin stops the code a tool runs with every thread it
started, and still runs what that code registered with `tart.OnEnd`; a loop that never yields can't hear it. Reply once
it has ended, even so. If it isn't running, send `tool/ended` with the same `params` instead. Until either comes, the
server counts it as running, and repeats the cancel after a reconnect in case it was lost.

## 5. `tools/changed` — re-register

Send this any time after the handshake to replace your **entire** tool list. It's a full
replacement, not a merge. Claude's tool list updates without a reconnect, which makes it the
hot-reload path while you're iterating.

```json
{ "jsonrpc": "2.0", "id": 7, "method": "tools/changed", "params": { "tools": [ /* full list */ ] } }
```

Omit `id` if you don't want a reply.

## 6. `role` and `test/*` — one plugin, several DataModels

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

The server keeps each playtest as one object with an id, a start time, its peers and, once
it's over, why it ended (`bridge/playtest.ts`). Everything about a playtest is a question to it.

A window can have several (`bridge/playtests.ts`). Studio links the next one's server while the last one's game still
shuts down, which a slow `BindToClose` can stretch to seconds, and it can run a solo and a multiplayer test at once.
Calls and questions are about the *current* one: Tart's own before a person's, then the latest, and one that is closing
only when there is no other. That is where a call starts, and it doesn't change under it: once a call has started a
playtest or looked at the open one, the plugin sends its id as `test` with every `test/*` and `tool/invoke` it still makes, and a
playtest's own DataModel always means the one it is in. Naming one that is over reaches nothing, never the next one,
unless the call itself restarted it through a tool: the result of that tool then has the new one's id as `test`.
Stopping "the current one" at the end of a timeline could otherwise end a person's game. The edit session drives it:

| method | params | result |
|---|---|---|
| `test/refresh` | `remainingMs` | nothing, once a window that Tart opened holds the scripts as its files are now, see section 12, or an error when they can't be built. Asked before anyone reads a script for the test, by the call that starts it, whose reply then says what changed. Takes `tool/cancel` as `test/start` does |
| `test/start` | `players`, `variables?`: errors are to come with their variables, `remainingMs?`: what is left of the call's own time | `id`, or an error describing the one Studio would refuse it for. A person's that is still closing after a few seconds isn't one: Studio is asked. With two or more players the answer comes once no other Studio is starting on the machine, see below |
| `test/ended` | `id`, `reason?` | `ok`. The call that started that test has returned, whether or not it is the current one |
| `test/status` | — | `running`: its age and clients as text, and how many other playtests are open. Absent when there isn't one. `id`: which one that is |
| `test/await` | `clients`: how many, `named?`: which numbers | `connected`, `reason` when they aren't, and `player`, the client that a call naming none reaches. The playtest knows how long its DataModels may take |
| `test/ready` | `remainingMs`: what is left of the call's own time | nothing once the game can be played: the agent's own `.tart/ready.*.luau` says so for its side, `Playtest/Ready.luau` for a side without one. `problem` when a file of theirs failed or never came true; a game that only stays busy is no problem. The call it is part of is told every 5 s, as for `test/start`. Takes `tool/cancel` as `tool/invoke` does |
| `test/breakMode` | nothing | `mode`: `never` or `other`, what the person has Studio do on errors, and nothing when that can't be told. An error's variables are only read for `never` |
| `test/borrow` | `name`, `was` | nothing. A test is about to change that setting of the person's, which was `was`. While it is noted, the next window that connects is asked to put it back |
| `test/return` | `name` | nothing. It is put back, which is noted until Studio has saved it, 3 s later |
| `test/stop` | — | once the current one is over: `problem` when it couldn't be ended. Others stay open |

Whatever starts a playtest goes through `Session.Launch` in the plugin, which asks these in order: `start`, `await` for
all its clients, and `ready`, unless its caller passed `ready: false`. The server remembers which call `test/start` came
from. The reply to that call, and to no other, says how long it took, in words and, if it has `structuredContent`, there
as `ready`: `seconds`, `by` (the files that said so) and `unsettled` (what kept the game busy to the end). `playtest`'s
`start` also gives `open`, after a failure too, `players`, `noVariables`, which is why errors come without theirs, and
`restarted` when it took a running test's place.

With `scripts`, `Playtest/Swap.luau` writes the changed Source once `test/start` has answered, so never while the test waits
for its turn or beside another that starts, and takes it back as soon as Studio links the test. `start` replaces a running
test, and what the call leaves out (players, lag, device, variables) is as it was in that one. `run` ends with its own test,
so beside a running one it is refused instead: the start it makes says so with `_run`.

A playtest's own DataModels send one of these, `test/errors`, as a notification: `total`, how many errors the game's
scripts have thrown since the DataModel started, and `list`, up to 20 texts with `count`, `at` when the text doesn't say
where, and `locals`. It goes out as errors happen and before the DataModel ends the test, never for a game without
errors. The server adds one line on them to replies of `playtest` and `run_timeline`, leaving out what a reply has shown.

A playtest is over when the last of its DataModels is gone. One that Tart started also waits for `test/ended`, because
Studio won't start another before then. From the moment its server is gone it is *closing*: a new DataModel is no longer
guessed to be part of it, and when it is the current one, `test/*` other than `test/ended` first waits for the rest to go.
So a `test/stop` that succeeds has left nothing of that test behind.

The server and each client of a test with two or more players are Studios of their own, and those start one at a time (section
12). So `test/start` waits for its turn, telling the call it is part of every 5 s what it waits for, which starts that call's
timeout over but not its deadline. The turn lasts until each of them has connected once, the test is over, or 90 s have
passed. `test/start` takes `tool/cancel`, and the plugin then still waits for the answer: the turn may have been given
already, and it gives it back with `test/ended`.

### How a playtest DataModel gets here

Studio links every playtest DataModel to the window that spawned it, over
[`PluginConnectionService`](https://create.roblox.com/docs/reference/engine/classes/PluginConnectionService). That link
says which window the DataModel belongs to and when it's gone, but not which playtest. Over its own socket, the edit session passes on what crosses it, unread
(`bridge/peer-frames.ts`, and `Bridge/PeerFrames.luau` in the plugin):

| frame | direction | meaning |
|---|---|---|
| `peer <number> +` | to the server | Studio linked a DataModel. Its plugin may not be running yet |
| `peer <number> ready <test> [<client>]` | to the server | its plugin is running, the id of the playtest it is part of, and which client of that one it is, if it is one |
| `peer <number> socket <url>` | to the plugin | where the DataModel may open a socket of its own. It works once, until the DataModel says `stay` |
| `peer <number> moved` | both | the last frame from that side over the link: the rest goes over the DataModel's own socket |
| `peer <number> stay` | to the server | the DataModel gave up on that address and stays on the link |
| `peer <number> <frame>` | both | one frame of that DataModel's own conversation, JSON or a `part …` |
| `peer <number> -` | both | the DataModel is gone, or the server is done with it |

`number` is the window's own count, never reused. Each one is a connection of its own to everything above
(`bridge/links.ts`), and belongs to its window because it came through it. Its hello needs only `sessionId`, `role`,
`alsoClient?` and `uptime?`: the token, place and tools are the window's.

The DataModel names its playtest itself, because neither the link nor the order of links tells two overlapping ones apart.
Tart passes `{ tart = <id> }` as the test's start arguments, which the test's server reads with
`StudioTestService:GetTestArgs()`. For a test that a person started, the server makes up a GUID. It puts the id on
`TestService` as the attribute `TartTest`, which every client has from its first frame, and keeps it in `CoreGui` for when
its plugin reloads. `CoreGui` is the copy it trusts: a place file saved from inside a test can hold the attribute of an old one.

Until `ready` the server only guesses: it counts the DataModel with the current playtest, or with a new one when that is over
or closing, so that waiting calls know something is coming. `ready` moves it if the guess was wrong.

A client's number is its own for the whole test, and each playtest counts its own. The window gives it, because the window outlives every connection and
the server: the number Studio gave its player, or, when another client has had that one, one above the highest ever used.
It goes with `ready`. The reply to the hello passes it on as `player`.
The window's own hello has every number given, by playtest id (`players`, `{ "<test>": [1, 2] }`), so a server that is new
can still tell a client that left from one that never was. It is there whenever
DataModels are linked, and empty while none has named its playtest, which Luau sends as `[]`. A call for a number reaches that client or nobody: it waits while the client may still
come, then says that it left and which ones are open. A call that names none reaches the lowest open number.

The conversation starts over the link, hello included, and moves to the DataModel's own socket once that is open. A hello
before `ready` is refused, and so is a socket whose first frame isn't `carry`. The move
saves the edit window's frame: 6–10 ms there and back instead of 13–14. The address stands in for a token, since only
that link ever carries it. The DataModel sends `moved` over the link and `carry` as the socket's first frame, the server
answers `moved` over the link, and what comes over the socket before the other side's `moved` waits, so nothing overtakes.
When Studio refuses the socket the DataModel stays on the link. When it drops, the DataModel says hello again over the
link and stays there. Its session keeps its calls and its
place in the playtest meanwhile, because those end with the link and not with the socket.

Between the two plugins, the edit session sends `up <greeting>` when it has a server and `down` when it doesn't. The
test side answers `<greeting> <test>` before its hello, so anything it sent to an earlier connection is told apart and
dropped. A client adds ` <own> <studio>`: the number it already has, for a window whose plugin was reloaded, and the one
Studio gave its player, each 0 when there is none.

When the edit session disconnects its DataModels stay linked, and they all say hello again once it's back.
An edit session that reconnects mid-test sends the `testId` it was given and the `players` above, then each `peer <number> +`,
then `test/linked`. Until that one, a DataModel that hasn't been named may still be coming, so calls for it wait.

A Studio without the service can't be reached in a playtest, and the plugin says so.

## 7. `tool/invoke` and `ctx/*` — tools calling tools, and shared state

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

`remainingMs` is what's left of the calling tool's own time. The server also
takes `tool/cancel { "id": 9 }` from the plugin, a notification naming the request, when that tool was cancelled or ran
out of time: it then cancels the tool it called.

The server resolves the name against the **edit** session's tools (a peer's calls through its window), routes on `arguments.context` exactly as an MCP call would, and replies with
`{ "ok": true, "result": <tool result> }`. `test` is the playtest it is for (see
"The playtest"), and the tool called gets it as `__test`, beside `__depth`. `depth` counts how deep the chain is; past 4 it's
refused as a loop. `fromGame: true` marks a call that code in the running game's VM made. The game's own scripts run in
that VM, so such a call may only read (tools tagged `readOnly`) or run code in a game's VM. A call whose caller's connection drops is cancelled too. Internal tools — anything tagged
`internal` — are reachable here and never advertised to the MCP client.

**`ctx/*`** is the timeline's shared context, held per edit session:

| method | params | result |
|---|---|---|
| `ctx/set` | `key`, `value`, `from`, `was` | `seq` |
| `ctx/note` | `text` | `ok` |
| `ctx/meet` | `who`, `of` | `ok`, once `of` contexts have sent it |
| `ctx/clear` | — | `ok` |
| `ctx/snapshot` | — | `values`, `writes`, `notes` |

A write is broadcast to every session of the window, whichever playtest it is in, but its writer, whose reply carries its `seq` instead. `seq` only grows,
and says which of two writes is newer, because a writer can hear another's while its own is on the way. Values cross as JSON. The plugin sends `ctx/set` before its event's reply on the same connection, and
`ctx/note` as a notification, so neither holds an event up. The server records writes in arrival order. A
`ctx/clear` is broadcast to every session, whoever asked for it.

`was` comes with a table that code changed in place, as `table.insert(ctx.log, x)` does: what the table was when that
DataModel last had it from the server or sent it. The server puts the change together with what others did to the table since
(`bridge/merge.ts`): both sides' new items and fields stay, and where both changed the same thing the later one wins and a note
says so. When that makes it another value than the writer has, the writer gets the broadcast too, and a reply without `seq`.

`ctx/meet` ends a timeline that was given no `duration`: each context sends it when its own events have returned, and
goes on for a second after the answer, so it still hears what another context's last event set off. `run_timeline` sends it
for a context whose part failed to run. A `ctx/clear` answers whoever is still waiting.

Luau table access cannot yield. Field reads use the local copy, which includes the calling
peer's own writes immediately. Use `ctx:Await` for a cross-peer dependency; it wakes on the broadcast.
A session that connects late is sent the same broadcasts it missed. The final assertion
reads `ctx/snapshot` after every context returns.

## 8. `source/drift` — the plugin asking the server

Studio can read its own scripts but not the disk; the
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
with `-32600` when the chat whose call this is part of has no `default.project.json` — start it from the project
folder, or point `TART_PROJECT` at one. A request the plugin
makes while it runs a call names that call's id as `call`, beside `method`: that is how the server knows whose it is.

## 9. `source/write` and `ledger/*` — the plugin asking the server to keep something

`source/write` writes a script's file on disk — the one Rojo syncs it from — so an applied fix lands
in the repo. Refused when the chat has no Rojo project, as above, or Rojo has no file for that path
(a Studio-only script is Studio's business).

```json
{ "jsonrpc": "2.0", "id": 9, "method": "source/write",
  "params": { "path": ["ServerScriptService", "Combat"], "className": "ModuleScript", "source": "..." } }
```

The reply is `{ "file": "<absolute path>", "previous": "<what the file held before>" }`, so the
caller can put it back. With `base`, it is refused unless the file still holds that text: edits were made to Studio's copy,
and would take back whatever only the file has.

`ledger/read` and `ledger/write` keep a per-place JSON record under
`~/.tart/optimization/<placeId>.json` for the optimization pass — one object per script path.
`ledger/write` takes `{ "key": "<script path>", "entry": { ... } }` and merges the fields in
(stamping `updatedAt`); an absent `entry` deletes the key. Both reply with `{ placeId, entries }`,
and a write adds `existed`: whether the key was there before.

## 10. `updates/*` — updates, by consent

After it accepts an edit session's hello, and whenever the plugin sends `updates/check {}`, the
server *reports* `updates/state { server, plugin, rojo, running, head, git }`: whether its git checkout
is behind upstream (`server: { from, to, commits }`, applied by `server/update-apply { commit }`,
which builds that commit aside and then swaps it in), whether the `Tart.rbxmx` bundled next to it differs from the
installed one (`plugin`, below), and the commit it's running vs. the one on disk:

```json
{ "plugin": { "sha256": "<hex>", "destination": "<path>", "fresh": false, "bytes": 311993 } }
```

The plugin shows a button. When a person clicks it, the plugin sends the sha it was shown:

```json
{ "jsonrpc": "2.0", "id": 9, "method": "plugin/update-apply", "params": { "sha256": "<hex>" } }
```

The server re-reads the bundled file and writes it only if its sha still matches, replying
`{ "destination": "<path>" }`, or an `InvalidParams` error when the bytes changed since the offer,
nothing is pending, or the request didn't come from the edit session. See
[`plugin-updates.md`](plugin-updates.md). `rojo` is offered and applied the same way, with `rojo/update-apply`.

## 11. Work the server does for the plugin

The plugin has no filesystem and no Open Cloud access, so the server writes files, draws pictures and uploads.

**A result is only data.** It may hold anything a snippet, a script or the game returned, so the server never looks
for work in it, whatever it is named.

### A tool's `job`

A tool in `src/plugin/Tools` hands over work as the second value of its `Run`. It travels beside `result`:

```json
{
  "jsonrpc": "2.0",
  "id": "k3f-4",
  "result": { "content": [{ "type": "text", "text": "exported 2 roots" }] },
  "job": { "name": "map", "ext": "rbxm", "data": "..." }
}
```

What is done with it depends on the tool the server called, not on the message (`TOOL_JOBS` in
`server/src/postprocess.ts`). A job from any other tool is ignored. The server adds a line saying what happened (also as `note` in
structured data), and
the picture if there is one.

Pictures of the 3D view go another way, since Studio gives a plugin no pixels: `CaptureService` writes each as a PNG in a
folder of its own. The moment one is there the plugin posts `picture` (see `post/process`) with `asked` and `written`, when
it was asked for and on disk in Unix milliseconds, and maybe `name` and `at`, the seconds on its label. The server takes the
file's bytes at once, because a playtest that starts, in any window, empties that folder. The reply's `outcome` is what went wrong, or empty.
`picture_notes` adds lines about them (`notes`).

A picture belongs to the agent's own call, which the server knows from the request's `call`: a call that a tool makes with
`tool/invoke` counts for the one it came from, however deep. When that call answers, or fails, the server adds a sheet of
all its pictures, whatever tool it was, or several when one couldn't show them legibly (`stitchContactSheets`). So neither a tool nor the plugin has anything to pass on for it, and every client of
a timeline adds to the same sheet. `capture_view`'s job is only the layout of its own.

A result's `notice` is what wasn't done as asked. The text has it too; the server adds it to the reply of a script that
returned something else.

A file's name has the number of the Studio process that wrote it. The server asks Windows which process is at the other end of
the DataModel's own connection, so pictures that several Studios take at one moment aren't mixed up. A client that Studio
refused a socket has only its window's link, which doesn't tell: its picture is taken when just one process wrote one then,
and is refused with the reason otherwise.

`screenshot_ui` and `mount_story` leave a GUI as `nodes`, a flat list of elements that the server draws.

### `post/process`

Luau asks for the rest with a request of its own, such as `tart.Render`:

```json
{ "jsonrpc": "2.0", "id": 7, "method": "post/process",
  "params": { "kind": "png", "name": "health-bar", "width": 256, "height": 256, "ops": [] } }
```

The reply is `{ "outcome": "[wrote the image to ...]" }`. The kinds are `REQUESTS` in the same file. Names can't hold
a path. Any DataModel may ask, but only the edit session may upload.

### `echo`

`{ "method": "echo" }` has no params and gets an empty reply at once. The plugin asks for one after a snippet has run,
because Studio takes in a message only once the lines printed before it are delivered.

### The API key

Only an MCP client's own `upload_image` call can set it. The server stores it and doesn't pass it to Studio, and
nothing on the plugin's connection can carry it.

## 12. Windows that Tart opens

`open` and `close` are the server's own tools (`studio/opened.ts`). The client's process resolves the path and builds a Rojo
project, since only it has the agent's folder and `PATH`. The bridge does the rest, one start at a time on the whole
machine (`studio/starts.ts`), in the same queue as playtests with several players: Studios that start together can sign the
person out.

Closing ends a process, and the person's own windows are processes of the same program. So `opened-windows.json` in the
state folder keeps the process id *and start time* of each window Tart opened, and a window is ended only if all of these agree:

- the socket this session came over belongs to that process, by Windows' own list of connections
- the process with that id started when Tart started it
- its title and Studio's `.lock` file still name the file it was opened with

Studio can't be asked whether there is something to save: it says yes to every place a plugin has been in. Instead the
plugin notes what others did (`Exec/Hands.luau`): steps in the undo history that it didn't make itself, and text typed in a script.
The server asks for that with `peer`, action `others did`. A yes, or no answer, keeps the window open unless the agent passes `discard`.

`tart.sync` serves a Rojo or Rogen project (`server/src/studio/serving.ts`) and has Rojo's plugin connect to it, through `peer`, action
`rojo`, which passes `to` on to the `BindableFunction` that `src/rojo/Door.luau` leaves in CoreGui. `server/src/studio/syncing.ts` decides
which window, and whether a place knows the project; the door itself refuses to delete anything without a yes. A chat's process tells the
bridge its project as it attaches (`sync` with `unasked`), and the bridge connects windows that know it, now and when they open later. Tart
ends only servers that it started, once their windows are closed and no other Studio is connected.

A test there never plays old files unawares. Before `test/start` the plugin asks `test/refresh`: the bridge builds the project
again (0.5 s for a real game) and compares the build with the one the window was opened with (`studio/place-changes.ts`, 0.1 s).
Scripts and folders that changed go to the plugin with `peer`, action `update`, which touches one only while it holds what Tart may
have left there. Properties of anything else aren't brought over: many can't be set by a plugin, and references between instances
would break. The reply names those, and what somebody changed in the window. A project that can't be built starts no test.

`open` does the same for a file that is open already. When that isn't enough, or with `discard`, it swaps the window for a new one.
The old one has to pass everything above, and `open` fails if it doesn't.

A window stays when the chat that asked for it ends, and `tart_status` says so. Tart doesn't close it by itself, because it
can't know that nobody wants it: a chat may be picked up again by a new process, what the agent made there is unsaved, and
the person may have asked for the window just to look at it.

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

**Send `id` back exactly as it came.** It is a string such as `9f2c41aa-7`, so `tonumber` loses it.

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
| `1008` | Bad token, bad handshake, a session of another version, or non-JSON | **No** — fix it first |
| `1009` | A single frame went over the size cap (8 MB) | No — send it in parts |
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
  Only after `-32004` stay connected and offer the updates, and dial again if that connection closes: an update of the
  server restarts it.
- **Closed without one** — the server stopped, restarted or isn't there yet. Retry every few seconds, and don't give up.

A supersede (`4000`) arrives after a good handshake, so two Studio windows sharing a `sessionId` take it from each other
again and again.

Generate the `sessionId` per window and never persist it and this stays theoretical — it's only
reachable when two windows genuinely share one.

While you're disconnected your tools disappear from Claude's list. The server still caches
your last registered list to `%USERPROFILE%\.tart\tools.json`, and setting
`TART_LIST_OFFLINE=1` makes it keep listing closed places — marked `[place not open in
Studio]`, and calling one returns an error telling Claude to open it.

That's off by default because a remembered place counts toward the naming rule below, so
listing closed places renames every tool as soon as the server has ever seen a second one.

## What Claude sees

With one place known, tool names pass through bare — `insert_part`. With two or more, they
get namespaced by sanitized place name (`My_Game__insert_part`), plus a 4-char suffix when
two of them would collide — either two places sharing a name, or the same place open in two
Studio windows (`My_Game_a3f1__insert_part`).

Only places that are actually connected count, so opening one place at a time keeps bare
names. (With `TART_LIST_OFFLINE=1`, remembered places count too.)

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
tart> call insert_part {"position": [0, 5, 0]}
  progress 1/3 finding space
  Inserted Part at 0, 5, 0
  ok in 412ms
```

Use it to get your plugin working before wiring Claude up at all. `npm run inspect` is the
same thing with the official MCP Inspector GUI.

## Testing without Studio

[`server/scripts/fake-plugin.mjs`](../server/scripts/fake-plugin.mjs) is a small Node
client for the basics: connect, handshake, register `echo`, answer calls and report progress.

```
cd server
npm start                  # terminal 1
npm run fake-plugin        # terminal 2 — prints every message both ways
```

Watching its `->` / `<-` log is the fastest way to see the exact byte-level conversation your
plugin needs to reproduce.
