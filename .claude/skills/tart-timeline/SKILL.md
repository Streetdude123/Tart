---
name: tart-timeline
description: Write run_timeline payloads for Tart, which run Luau across Studio, a live server and live clients on one clock, shared ctx state, tool calls mid-run, real input and assertions. Use for anything needing a running game, timing, or more than one context.
---

# Timelines

One `run_timeline` call starts a playtest, runs code everywhere, collects into a shared table and judges the result. Prefer one timeline with ten events over ten `run_luau` calls.

## Before you write this yourself

- A window to test in: `const game = await tart.open("default.project.json")` in `execute` builds and opens it, and from then on `tart.run_timeline` and `tart.close()` mean that window. Each new playtest there runs the scripts as the files are by then. Leave the user's own window alone.
- Waiting for the game to load and build before the first event: starting a playtest already does. For more, such as "the round has begun", write it once in the project's `.tart/ready.server.luau` or `.tart/ready.client.luau`, a body that returns true.
- A picture at a moment, or a film of an effect: `tart.Shot("hit")` and `tart.Film(1.5, 12)` in any client event, or in plain `run_luau`. Neither waits, so `task.wait` for what comes next. They come back on one sheet timed from the start.
- A run that starts when something in the game comes true: `waitUntil` in `run_luau` and `playtest`.
- Clicks and keys without a schedule: `input` is in every client code of `run_luau` and `playtest` too ([input](#input-client-only)).
- A changed script or value to test: `playtest { action = "run", scripts = { { script = "ServerScriptService.Pad", edits = { { old = "UP = 90", new = "UP = 115" } } } }, client = "..." }` runs with it and leaves the place and the file alone. With `action = "start"` it stays open, and a timeline runs in it.

## Shape

```json
{
  "players": 1,
  "events": [
    { "at": 0,   "context": "plugin", "blocking": true, "code": "..." },
    { "at": 0.2, "context": "server", "code": "..." },
    { "at": 0.5, "context": "client", "player": 1, "code": "..." }
  ],
  "assertion": "return ctx.stunned == false"
}
```

- `at` is seconds from start. Leave `duration` out: the run ends 1 second after every event of every context has returned, up to 300 seconds after the last one starts. Give it for a watcher that never returns: seconds held **after** the last event starts, whatever is still running. A run held open long after its last event says so in its notes: what you wanted to see had gone by then.
- Each `code` is a function body with `ctx` and `tart` in scope. What it returns comes back by the event's `label`, or as `client 1 at 0.5s`. `ctx` is for what other events and the assertion read. For code already on disk, pass `"@path/to/file.luau"`.
- A last line `game errors: ...` counts what the game's own scripts threw in that playtest outside the output shown, startup included. It doesn't fail the timeline.

| context | runs in | for |
|---|---|---|
| `plugin` | Studio's edit DataModel | script source, the edit session |
| `server` | live playtest server | player state, server modules, remote handlers |
| `client` | a live test client | input, UI, local effects, sending remotes like a player |

Plugin-only payloads start no playtest. Any server or client event starts one if none is open, and stops it after unless `"keepOpen": true` or one was already running.

## ctx

A table every context shares. A read gives the latest value this context has heard of, at once. Something another context may still be writing needs `ctx:Await(key, timeout)`, 5 seconds by default.

```lua
-- wrong: races the other context's write
if ctx.ready then ... end

-- right: a miss returns nil and is noted in the report
if ctx:Await("ready", 2) == nil then return end
```

With several clients, every client gets every write, and of two assignments to one key the last to reach the Tart server wins. So collect in a table that one event makes, `ctx.log = {}`, and change it in place: `table.insert(ctx.log, x)`, `ctx.hits[player.Name] = 3`. Changes in place reach the others before this context's next `Await`, `Note`, `Snapshot` or assignment, as the event ends, and about ten times a second meanwhile. What several contexts add to one table is all kept. Only when two change the same field at once does one win, and the notes say which. Values travel as plain data. Send an instance as `tart.Serialize.Render(value)`.

`ctx:Note("text")` adds a report line, `ctx:Snapshot()` copies the table. Don't name keys `Await`, `Note` or `Snapshot`.

## Assertion

Runs in Studio **after** every context finishes, with `ctx` and `tart`. `true` passes; `false`, nil or an error fails. Any other value is neither: the reply starts with `DONE` and gives it back. In `execute` the reply is `data`: `passed`, `value` (what the assertion returned), `returned` (what the events did), `ctx` and `notes`. With no assertion, a run is `DONE`, or `FAIL` when an event failed. A run that fails or is cut short still gives back what it had by then: `ctx`, what events returned, pictures, and what the assertion said.

## tart library

- Server and client events run in the game's own VM, so `require` gives the live module the game's scripts use.
- `tart.Tool(name, arguments)` calls another Tart tool, returns `ok, text, data`. Plugin events may call any; server and client events only tools that read, and `run_luau` in the game, since the game's own scripts share their VM. E.g. a client event asking the server: `tart.Tool("run_luau", { context = "server", code = "..." })`.
- `tart.Render(canvas, name)` writes a Canvas to PNG (only the server has a filesystem).
- `tart.OnEnd(x)` undoes something when the timeline (or a `run_luau` snippet) ends, times out or is cancelled: a function is called, a connection disconnected, an instance destroyed. Threads started with `task` stop too, unless it ended by itself.
- `tart.lib.<Name>` is any library saved with `define`.
- `tart.Load.Ready()` waits until the character has fully loaded, on either side. `tart.Load.Wander(tart.input, { seconds = 5 })` makes a client walk and jump about, for realistic load.
- To watch or attack remotes, or time one function, read [tart-debugging](../tart-debugging/SKILL.md). For `tart.Profile`, read [tart-optimization](../tart-optimization/SKILL.md).

## input (client only)

Drives the real input path, so keybinds, ContextActionService and UI see it like a person. Calling a handler directly skips where the bug usually is.

```lua
input:Tap("W", 0.4)              -- always released
input:Hold("LeftShift")          -- released when the code ends
input:Click(hud.Shop.Buy)        -- then "left" | "right" | "middle"
input:Drag(item, slot)           -- over 0.2 s; a third argument is the seconds
input:Drag({100, 500, 300, 500, 300, 700}, 1)                 -- rub or trace: through every point
input:Touch(button)              -- tap; second argument holds
input:Touch({100, 500, 300, 500}, 0.3)                        -- swipe through points
input:Touch({{300, 400, 200, 400}, {500, 400, 600, 400}}, 0.5) -- pinch: one list per finger
input:Type("hello")
input:Scroll(list, -3)
```

Every corner of a path reaches the game in a drawn frame of its own, so a path of many points takes longer than its seconds in a window that draws slowly, and the output says so.

Each call returns once the game has seen it, so check on the next line. Pass objects: one that isn't up yet is waited for, up to a second. `x, y` counts from above the top bar, unlike `AbsolutePosition`. A call that can't be done (covered, off screen, `Escape`) raises an error that says why; wrap it in `pcall` to go on.

`tart.input` is the same thing under its full name, a dot or a colon calls its methods, and any client code has it, `run_luau` included. A client has one keyboard and one mouse. Code that runs at the same time shares them: a key is up once the last holder lets go, and mouse gestures take turns. When a call's code ends, so does everything it held.

### Playing the game

```lua
input.WalkTo(workspace.Shop.Counter)   -- with the movement keys, round what is in the way
input.LookAt(workspace.Sign)           -- turns the view with the mouse
input.Use("Open")                      -- the nearest prompt that says so: goes there, faces it, holds its key
input.Click("Buy")                     -- the button on screen that says so
task.wait(0.5)
return Screen()                        -- what the player sees now, as text
```

- Targets are parts, models, prompts, ClickDetectors, players, positions, or the words on a prompt. Prefer the words `Screen()` showed.
- They move and look only as a player can, so a failure is a finding about the game first. The error says where the player stopped and what is in the way, or why the prompt didn't show: too far, off, another one shown, the view of it blocked.
- `Screen()` lists `[buttons]` in brackets, prompts with key and hold time, and labels in the world with their position. `+` marks what is new since the last `Screen()`. Return it after each step, and take a `Shot()` only for how something looks.
- Walking takes the time it takes a player: raise `timeoutSeconds` for a long way.
- Hold `LeftShift`, or whatever the game sprints with, around a `WalkTo` to run.

## blocking

Events normally fire and move on. `"blocking": true` makes the schedule wait. Use it for setup at `at: 0` only; a long blocking event pushes everything after it.

## Example: permanent stun

```json
{
  "players": 1,
  "events": [
    { "at": 0, "context": "server", "blocking": true, "code":
      "local p = game.Players:GetPlayers()[1]\nrepeat task.wait() until p.Character\nctx.ready = true" },
    { "at": 0.3, "context": "client", "code":
      "ctx:Await('ready', 5)\ninput:Tap('Q')" },
    { "at": 0.5, "context": "server", "code":
      "ctx.rightAfter = require(game.ServerScriptService.Combat.StateModule).Stunned" },
    { "at": 3.5, "context": "server", "code":
      "ctx.later = require(game.ServerScriptService.Combat.StateModule).Stunned\nctx.walkSpeed = game.Players:GetPlayers()[1].Character.Humanoid.WalkSpeed" }
  ],
  "assertion": "return ctx.rightAfter and not ctx.later and ctx.walkSpeed > 0"
}
```

## Limits

- 200 events, 8 players, and 300 seconds of `duration`. If you give one, make it cover the slowest event, because the report is taken when it ends.
- All events compile before the clock starts, so a syntax error stops the run up front.
- The report's text cuts a string in `ctx` at 400 characters; `data.ctx` has it whole.
- Slow network or another device: `run_timeline` has no option for either. Start the test first with `playtest { action = "start", lag = 100, device = "phone" }` (`lag` is ms per round trip: 100 is mobile data, 330 a bad one) and the timeline runs in it. `playtest` with `scripts` keeps both when it restarts the test, and Studio's own settings come back afterwards.
- Frame-exact repeats: use [r-engine](https://github.com/Anime-Vanguards/r-engine) if it is installed.
