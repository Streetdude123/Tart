---
name: tart-debugging
description: Debug Roblox runtime state and review server-side remote handlers with Tart. Use for live module state, traffic observation, security audits, and timing a function under load.
---

# Debugging the running game

Live debugging needs a playtest: `playtest { action = "start" }`, or a `run_timeline` with server or client events starts its own. Source review can start from the edit session or project files.

## A module's real state

In a playtest, `run_luau` runs in the game's own VM, so `require` returns the module the game's scripts hold, with its live state:

```lua
-- run_luau { context = "server" }
local Effects = require(game.ReplicatedStorage.Modules.Effects)
return { active = Effects.Active, count = #Effects.Queue }
```

`vm = "plugin"` is for what only Studio may do. A `require` there makes a fresh copy, which looks newly started and hides what the game built up. From that VM, `tart.Game.Require(path, field?)` and `tart.Game.Run(source)` reach the live module. Both return `ok, text, data`.

## What the player sees

`capture_view { context = "client" }` with nothing else is the player's exact view, HUD included. With `target`, `angles` or `cameras` it hides the HUD and puts up to 6 views in one image. `devices = { "phone", "tablet" }` shows it on each of those. For UI alone, use `screenshot_ui`.

## Remote traffic

```lua
tart.Remotes.WatchAll(game.ReplicatedStorage.Remotes)
-- later event
ctx.traffic = tart.Remotes.Report()
```

- **RemoteEvent** is observed: an extra `OnServerEvent` listener can't change behaviour.
- **RemoteFunction** has one callback, so its calls are only seen in a playtest you start from edit with `tart.Remotes.Playtest(players?)`. It stops a playtest that is already running, and names the handlers it can't watch. `Report()` in that playtest lists the calls.
- `WatchAll` also catches remotes made later. `Watch(remote)` does one, `Calls()` gives the raw list, `Clear()` empties it.
- Watch server-side to see what clients send, client-side to see what the server pushes.
- To attack your own handlers with that traffic, set `ctx.shapes = tart.Remotes.Shapes()` in a server event, then `ctx.attack = tart.Exploit.FromTraffic(ctx:Await("shapes"))` in a client event: it replays each remote with broken arguments and lists what the server accepted.

## Reviewing remote handlers

For security audits or changing a server-side handler:

1. Find `OnServerEvent` and `OnServerInvoke` in the project and its remote router. Read each handler and follow its validators and services. Studio-only source: `search_scripts` per binding pattern, grouped together; `drift = true` to tell the Studio copy from Rojo's.
2. Check what the server verifies before changing state: permission and ownership, input type and bounds, server-owned currency or progression, rate limits on costly or state-changing actions. Trace shared validation once and check each caller reaches it before the effect.
3. Report handler and location, the missing or misplaced rule, affected state and the fix. Say what was outside the review. Verify fixes with the project's handler or validator tests: allowed requests pass, rejected ones leave state unchanged.

Platform guidance: [client-server boundary](https://create.roblox.com/docs/scripting/security/client-server-boundary).

## Timing a function under load

```lua
local report = tart.Bench.Run(function()
    Combat.ResolveHit(dummyA, dummyB)
end, { times = 2000, perFrame = 50, warmup = 20 })
ctx.hit = tart.Bench.Summarise(report)
```

- Options `{ times, seconds, perFrame, args, warmup }`. `perFrame` yields between batches like real load.
- Report: `calls, errors, firstError, totalMs, meanMs, minMs, maxMs, p50Ms, p95Ms, p99Ms, elapsedSeconds`. **Read p99, not mean**; a p99 forty times the median is the hitch.
- Bench says how long, not where or what else ran. For that, `profile_scripts` (tart-optimization).

## Without Studio

A bug that only shows on slow connections: `playtest { action = "start", lag = 330 }` adds that many ms to every round trip. Same-frame repeats and exact delays reproduce faster offline with [tart-headless](../tart-headless/SKILL.md), if r-engine is installed. Write the repro as a failing playtest, then fix it here against the real engine.

## Output and errors

`get_logs { context = "server" }` reads the live server's output buffer, including your scripts' errors. Timelines fold each context's output into their notes.
