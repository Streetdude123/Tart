# Using Tart

Tart is for work that needs live Studio. [What it's for](README.md#what-its-for) says which jobs belong to
other tools.

To change Tart itself, read [docs/development.md](docs/development.md) first.

If `AGENTS.local.md` exists beside this file, read it before starting. It holds private instructions
for this checkout.

Do a whole job in one `execute` script: read, change, playtest, check, and return only the answer.
Use one call when a tool accepts a list. Split the job only when you must see a result before you
can decide the next step.

- **UI review.** Wait for `mount_story` with `keep = true` to finish before auditing its mount.
  Mounts share `StarterGui.TartStory`, so finish each review before mounting a different story.
- **Playtests.** `playtest` with `action = "run"` starts the game, runs your `server`, `client` and
  `check` Luau in that order, and stops it. Use `run_timeline` when events need exact timing or several
  sides at once, and make dependent events wait on a known completion signal through `ctx:Await`.
- **Profiling.** Put known targets in one `profile_scripts` call, up to eight at a time. When
  the cause is still unknown, call it with no options first.

For a security audit, start with the project's server-side remote handlers and the validation
helpers they call. Check authorization, input validation, server-owned state, and rate limits.
Report code locations and recommended fixes. The [debugging skill](.claude/skills/tart-debugging/SKILL.md#reviewing-remote-handlers)
covers how to trace handlers when part of the source lives only in Studio.

## Reporting Tart issues

If you run into a bug, crash, or broken tool behavior in Tart itself (not in the user's game),
report it on [GitHub Issues](https://github.com/osabased/Tart/issues) with the tool call,
error message, and minimal reproduction steps (or ask the user to file it if you don't have
GitHub access).
