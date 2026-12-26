<p align="center">
  <img src="assets/logo.png" alt="A frosted strawberry Pop-Tart" width="220" />
</p>

<h1 align="center">Tart</h1>

<p align="center">
  Lets a coding agent work in Roblox Studio, in few steps and few tokens.
</p>

Tart connects Claude Code, or any other MCP client that runs local servers, to the place you have open in Studio. The agent can read and change the place, run Luau, start playtests with several players, take pictures and find slow code.

It does all of that through one tool, `execute`, which runs a short script. A whole job fits in one call:

```js
return await tart.playtest({
  action: "run",
  server: `
    local player = game.Players:GetPlayers()[1]
    local character = player.Character or player.CharacterAdded:Wait()
    character:WaitForChild("Humanoid").WalkSpeed = 32
    return character.Humanoid.WalkSpeed`,
  client: `
    task.wait(0.5)
    return game.Players.LocalPlayer.Character.Humanoid.WalkSpeed`,
})
```

```text
{"server":{"value":32},"client":{"value":32}}
```

That started a playtest, set a speed on the server, checked that it reached the player and closed the test. The agent only had to read the last line.

## What it's for

Tart is for work that needs **live Studio**: reading and editing the open place, playtests, what the player really sees, real lag, and exporting maps and UI to files.

When the project's files or an exported file can give the answer, these tools are quicker and don't need Studio. They are separate installs, and Tart works without them:

| To check | Use |
|---|---|
| Game code: repeatable tests, several players, comparing two versions | [r-engine](https://github.com/Anime-Vanguards/r-engine) |
| How UI looks and fits a screen | [r-interface](https://github.com/Anime-Vanguards/r-interface) |
| How a model looks, and what it costs to draw | [r-object](https://github.com/Anime-Vanguards/r-object) |

They imitate Roblox, so confirm the final result in Studio with Tart.

## What you get

- **Little to read up front.** The tool list and instructions together stay under 3,400 characters, and a test fails if they grow past that. They don't change when Studio windows open and close, so the prompt cache stays valid. An agent looks up a tool's arguments with `tart.help("playtest")` when it needs them.
- **Short answers.** Similar rows share one header, repeated log lines are printed once, and a reply over 12,000 characters becomes an overview of about 2,500, unless leaving out one huge script makes the rest fit. All of it stays available through `tart.out(id)`.
- **The game's real state.** In a playtest, `run_luau` runs beside the game's own scripts, so `require` returns the module the game is using and not a fresh copy.
- **Playtests that end.** A test counts as stopped only once its window has closed. Errors the game threw along the way are in the reply, asked for or not.
- **Undo.** Each edit the agent makes with `run_luau` is one step in Studio's undo history. That history doesn't hold script text, so `tart.Undo()` puts back what `tart.Edit` changed.
- **A steady connection.** A small background process on `127.0.0.1:8792` holds the link to Studio, so restarting your agent or opening a second one doesn't drop it.

## Setup

You need **Node 20 or newer**, **git** and **Rojo 7.7** on your `PATH`. With Rokit, `rokit install` in the cloned folder gets Rojo.

1. Clone and build. This also makes the Studio plugin, `Tart.rbxmx`.

   ```bash
   git clone https://github.com/osabased/Tart
   cd Tart
   npm ci
   ```

2. Add it to your agent. For Claude Code:

   ```bash
   claude mcp add tart -- node "<path to Tart>/server/dist/index.js"
   ```

3. Copy `Tart.rbxmx` into Studio's plugins folder and restart Studio. The folder is `%LOCALAPPDATA%\Roblox\Plugins\` on Windows and `~/Documents/Roblox/Plugins/` on macOS.

4. Start an agent session once, which creates your token, then print it:

   ```bash
   npm --prefix server run token
   ```

5. On the **Plugins** tab in Studio, click **Tart**, paste the token and press **Connect**.

6. In your game's folder, tell its agents about Tart:

   ```bash
   node "<path to Tart>/server/dist/index.js" init
   ```

   This adds a short block to the game's `AGENTS.md` that says how to use Tart and which guide to read for which job. Your own text stays as it is. If you forget, Tart reminds your agent the first time it uses Tart in a Rojo project that lacks it. You run this once per game: after that, Tart updates the block itself whenever an agent starts in the game's folder, and an older Tart leaves a newer block alone. Claude Code reads a `CLAUDE.md` instead when there is one, and `init` then tells you the line to add to it.

To check the setup, ask your agent to run `tart.status()`.

**Updating:** the panel has an **Updates** section that shows when this repo has something newer. Nothing installs until you press **Update** ([how it works](docs/plugin-updates.md)).

After an update, start a new agent session, or restart its Tart connection. A session that is already open keeps the old version.

**Guides:** `.claude/skills/` teaches an agent building, UI, timelines, debugging and optimization. An agent reads one from any folder with `tart.help("tart-ui")`, so there is nothing to copy. In this repo they also load as skills.

## Tools

In a script, every tool is `await tart.<name>(args)`.

| Read and change | |
|---|---|
| `run_luau` | Runs Luau in the editor, or on the server or a client of a playtest. |
| `query` | Finds instances by class and returns the path of each with the fields you name, or only a count. |
| `get_tree` | Shows what is under an instance, with similar siblings on one line. |
| `search_scripts` | Reads the place's scripts, or those with a word in them: a few small ones and those you name whole, of others the lines and sizes. `drift: true` compares Studio with the files on disk. |
| `tart.Edit` | Finds and replaces in a script for good, in Luau: `tart.Edit("ServerScriptService.Shop", {{"price = 5", "price = 6"}})`. It answers with the lines that changed. |
| `count_lines` | Lists scripts by length and marks the ones with hot loops. |
| `get_logs` | Reads Studio's output. |
| `define`, `libs` | Keep a Luau module for this place, so later calls can use it as `tart.lib.<Name>`. |
| `export_rbxm` | Saves part of the place to `~/.tart/files/<name>.rbxm`. |

| Studio windows (Windows only) | |
|---|---|
| `open` | Opens a `.rbxl` file or a Rojo project in a Studio window of its own. |
| `close` | Closes a window that `open` opened, and never another one. |

| Test | |
|---|---|
| `playtest` | Starts, stops or checks a playtest, or does a whole run in one call. It can change scripts for that one test, by `edits` or whole, add network lag, or play on a phone, tablet or console. |
| `run_timeline` | Runs steps on Studio, the server and the clients on one clock, with real input and assertions. |

| Look | |
|---|---|
| `capture_view` | Puts up to 24 camera views on labeled pictures, up to six on each. In a playtest it can show exactly what the player sees, also on several devices at once. |
| `tart.input` | The player's real keys, mouse and fingers in any client Luau: `tart.input.Click(button)`, `tart.input.Hold("W", 1.5)`. What the code held is let go of when it ends. |
| `input.WalkTo(part)`, `input.LookAt(part)`, `input.Use(prompt)` | Play the game as a player does. They walk with the movement keys along a path, turn the view with the mouse, and hold a prompt's key as long as it takes. When a player couldn't do it, the error says why: the door in the way, a prompt out of range or turned off. |
| `tart.Screen()` | What the player sees, as a few lines of text: what is written on screen and in the world, which buttons can be clicked, the prompts in range, and what changed since the last look. |
| `tart.Shot(label?)`, `tart.Film(seconds, count?)` | Not tools, but calls inside the Luau you run: they picture what the player sees at the very moment your code picks. All pictures of one call come back on one labeled, timed sheet, also when the code fails. |
| `mount_story` | Shows a UI Labs story in Studio. |
| `screenshot_ui` | Draws a `ScreenGui` or one of its parts to a PNG. |
| `audit_ui` | Checks spacing, strokes, corners, type and alignment. |
| `inspect_style` | Explains which `StyleSheet` rules reached an instance and which didn't. |
| `upload_image` | Uploads a PNG to Roblox and returns its asset id. |

| Speed up | |
|---|---|
| `profile_scripts` | Says why the game is laggy, or times the functions and scripts you name. |
| `lint_hotpaths` | Finds code that tends to be slow, without running it. |
| `apply_fix` | Writes a fix to the Rojo file, runs your check and takes the fix back if it fails. |
| `optimization_ledger` | Remembers what was measured, tried and kept in each place. |

Some more that the names don't tell you:

- **Tips:** when a script works but goes around something Tart has, such as reading `LogService` where `get_logs` would do, its reply ends with one `tip:` line. Each tip comes once per connection.
- **Several windows:** pick one with `tart.place("My_Game_3f2a")`. `await tart.places()` lists them.
- **A window to test in:** `const game = await tart.open("default.project.json")` builds the project, opens it and gives you the place. From then on, also in later calls, plain `tart.playtest` and the rest go to that window, whatever else is open. If your chat opened several, name one, as in `game.playtest`. When the window is gone, Tart says so instead of using another. Agents that share a client share this too, so while other windows are open the reply names the one it used. `tart.status()` lists the windows Tart opened, and which of them no chat is using any more.
- **Rojo and Rogen:** `await tart.sync()` serves the project in your agent's folder, or finds the server that does already, connects Studio to it, and answers once the files are in. `tart.place("My_Game_3f2a").sync()` says which window. A place that had this project last is connected by itself when a chat begins in its folder. When files would delete something that only Studio has, or the place never had this project, Tart lists what would change and waits for your yes. It works through Rojo's own plugin, so press **Add** beside Rojo in the Tart panel once, then restart Studio.
- **Edit files as you go:** before each playtest, a window that Tart opened gets the scripts that changed. When something else in the files changed too, Tart says so, and opening the project again swaps the window for a new one. If somebody edited in the window by hand, Tart leaves it open and says so.
- **Building:** `tart.Scene.Lint(root)` in Luau finds floating and buried parts, overlapping surfaces that flicker, and collision mistakes. Tart builds with parts, and asks before it makes and uploads meshes.
- **Ready to play:** whatever starts a playtest answers once the game has loaded and stopped building. If yours needs more, such as a round that has begun, write `.tart/ready.server.luau` or `.tart/ready.client.luau` in the project folder: Luau that returns true when that side can be played. `tart.help("ready")` has an example.
- **Errors:** a one-player `playtest` started with `variables: true` also shows the local variables where an error happened. This works on Windows, with Studio set to never break on errors.
- **Icons:** `node server/scripts/icons.mjs spec.json` draws SVG icons as large PNGs, ready for `upload_image`. Run `npm --prefix openpencil-headless install` once before the first one.

## Measured

`claude-sonnet-5-6` at medium effort did 20 jobs in a small game with Tart and with three other Studio servers: [Gizmo](https://github.com/V4IN-GLORY/Gizmo), which Tart grew out of, Roblox's own, and [Chrrxs'](https://github.com/chrrxs/robloxstudio-mcp).

| | Tart | Gizmo | Roblox | Chrrxs |
|---|---:|---:|---:|---:|
| Right answers | 40 of 40 | 99 of 100 | 100 of 100 | 99 of 100 |
| Input tokens, all 20 jobs | **442k** | 958k | 2,773k | 1,346k |
| Time, all 20 jobs | **403 s** | 505 s | 562 s | 442 s |
| Cost, all 20 jobs | **$0.58** | $1.07 | $2.26 | $1.28 |
| Cost, the 9 in a running game | **$0.23** | $0.65 | $1.17 | $0.62 |
| Cost, the 11 in the editor only | **$0.36** | $0.43 | $1.09 | $0.70 |

Each number is for doing the jobs once: the median of five rounds, or of two for Tart. The lowest is bold. The other three were measured on 25 December 2026, and Tart again a day later, after an update. A Roblox game was running on the computer that second time, which probably slowed Studio down: before the update, without it, Tart took 373 s.

Tart costs less than Roblox's server and Chrrxs' at both kinds of work, and less than Gizmo where the game has to run. In the editor alone, the two are about level. Tart isn't best at everything: Gizmo fixed a shop screen for a quarter less, in under half the time. All four got nearly everything right, so these jobs don't show which one is more accurate. This is one model and one small game, without the guides that come with Tart and Gizmo. [How it was measured](server/scripts/agent-bench/FOUR-WAY.md).

Tart was tuned on 8 of those 20 jobs for that update. So the update was also measured on eight other jobs that Tart was never tuned on, seven of them in a running game:

| | Before | After |
|---|---:|---:|
| Right answers | 16 of 16 | 16 of 16 |
| Input tokens, all 8 jobs | 600k | **403k** |
| Time, all 8 jobs | 406 s | **339 s** |
| Cost, all 8 jobs, with nothing cached before | $0.77 | **$0.59** |

A job costs 23% less on average, with a 95% range of 13% to 32%.

How long single calls take, in one Studio window. This was measured separately, without Chrrxs' server. Medians of 30 rounds, or 10 for playtests:

| | Roblox | Gizmo | Tart |
|---|---:|---:|---:|
| Text an agent gets before any work, tokens | 27,000, or 2,800 where tools load on demand | 1,013 | **838** |
| `run_luau` | 83 ms | 50 ms | **17 ms** |
| Find, change and verify parts | 83 ms | 49 ms | **17 ms** |
| `capture_view`, two views | | 2,093 ms | **557 ms** |
| Starting a playtest, until both sides answer | 3,348 ms | 2,620 ms | 2,670 ms |
| Stopping a playtest | | 1,446 ms | **996 ms** |
| Start, ask server and client, stop | 4,430 ms, 4 calls | 3,798 ms, 1 call | 3,770 ms, 1 call |

Tart's replies about playtests are up to 130 bytes longer than Gizmo's, because they say which errors the game threw. `mise run live -- --compare` measures it again.

Some Studio sessions refuse plugins the faster way of taking pictures. Four views then take about 1,800 ms with Studio in the background, or 1,000 ms in front.

## Settings

Set these as environment variables when you add the server:

```bash
claude mcp add tart -e TART_PROJECT="D:/MyGame/default.project.json" -- node "<path to Tart>/server/dist/index.js"
```

| Variable | Default | What it does |
|---|---|---|
| `TART_PROJECT` | nearest `default.project.json` | The Rojo project that `apply_fix` and drift checks use. |
| `TART_MODE` | `code` | `code` gives the agent only `execute`. `hybrid` adds `run_luau`, `query` and `playtest` as tools of their own. `classic` lists every tool. |
| `TART_PORT` | `8792` | The port. Set the same one in the panel. |
| `TART_HOME` | `~/.tart` | Where the token, pictures and saved modules are kept. |
| `TART_DISABLED_TOOLS` | none | Tools to hide, separated by commas. |
| `ROBLOX_API_KEY` | `~/.tart/roblox-api-key` | The Open Cloud key for `upload_image`, where Studio can't upload by itself. It needs to read and write assets. |
| `ROBLOX_GROUP_ID` | none | Uploads images to this group instead of your account. |

<details>
<summary>Less common settings</summary>

| Variable | Default | What it does |
|---|---|---|
| `TART_TIMEOUT_MS` | `30000` | How long one tool may take. |
| `TART_CODE_TIMEOUT_MS` | `120000` | How long an `execute` script may run, not counting the tools it calls. |
| `TART_MAX_CALL_MS` | `900000` | The longest any call may take, whatever progress it reports. |
| `TART_MAX_MESSAGE_MB` | `64` | The largest message the plugin may send. |
| `TART_NO_DAEMON` | off | `1` stops Tart from starting its background process. |
| `TART_LIST_OFFLINE` | off | `1` keeps listing the tools of closed places. |
| `TART_QUERY_MODE` | `query` | How `classic` mode offers queries: `query`, `baseline`, `helpers` or `defer`. |
| `TART_PLUGINS_DIR` | Studio's plugins folder | Where plugin updates are written. |
| `TART_AUTO_SYNC` | on | `0` stops Tart from connecting a place to its Rojo or Rogen project without being asked. `tart.sync()` still does. |
| `TART_GIT` | `git` | The path to git, if your agent's `PATH` doesn't have it. `off` turns update checks off. |

</details>

## When something is wrong

Run `tart.status()` first. It lists the connected windows, or says what to do when there is none.

- **The panel says `refused`:** the panel's Token field must hold what is in `~/.tart/token`, or the plugin and the server are different versions. Update both in the panel.
- **It keeps saying `reconnecting`:** nothing is listening on that port. Start an agent session.
- **It says `not connected`:** press **Connect**.
- **The background process is stuck:** run `node server/dist/index.js --stop-bridge`. The next call starts a new one.
- **Updates says this isn't a git clone, or can't find git:** install from a clone, or set `TART_GIT`.

## Working on Tart

| Folder | What is in it |
|---|---|
| `server/` | The MCP server, the sandbox that runs `execute` scripts, and the background process. |
| `src/plugin/` | The Studio plugin: panel, tools and playtest runner. |
| `src/rojo/` | What Tart puts into Rojo's plugin so that `tart.sync()` can connect it. |
| `.claude/skills/` | The guides for agents. |
| `openpencil-headless/` | An optional MCP server for drawing icons. |
| `docs/` | [The protocol](docs/protocol.md), [updates](docs/plugin-updates.md) and [a building benchmark](docs/benchmark-cathedral.md). |

`mise run check` builds and tests what a change affects. The rest is in [docs/development.md](docs/development.md).

To add a tool, put a `ModuleScript` that returns `Definition` and `Run` in `src/plugin/Tools/`. The plugin finds it by itself, and [the protocol](docs/protocol.md#2-tool-definitions) has an example.

## Credits

Tart began as a copy of [Gizmo](https://github.com/V4IN-GLORY/Gizmo) by V4IN-GLORY, and much of the code is still theirs. It is under the same [MIT license](LICENSE).

The logo is cut out of a [public-domain photo](https://commons.wikimedia.org/wiki/File:Pop-Tarts_Frosted_Strawberry.jpg) by Scott Ehardt. [LibMP](https://github.com/Roblox/libmp) and its examples are bundled under their own licenses, listed at the top of `LibMP.luau`.
