# Changing Tart

Once per clone: `rokit install`, `npm ci` and `mise trust`. After that:

```bash
mise run check       # builds and tests what your change affects, and skips the rest
mise run -f check    # everything; add -c to go on after a failure
```

Quicker still while you work on one thing:

```bash
lune run tests/run Links                                  # plugin cases whose name contains "Links"
cd server && node --test scripts/test-windows.mjs         # one server test file, after `mise run build`
```

## Rules

- Tart's edge is speed and few tokens. No new tool, runtime dependency or up-front text without a measured gain;
  `test-upfront.mjs` holds the size down.
- After changing a tool's `Definition`, run `lune run server/scripts/snapshot-tools write`: the server lists tools from
  that snapshot.
- A test may not wait for real time to pass. Use the virtual clock in `tests/`, or make the wait a setting and shorten it.
- Work on several things at once in worktrees under `.local/wt/`. They find the repo's own `node_modules`, so they need
  no install: `git worktree add .local/wt/<name> -b <name>`, then `mise run build` there.

## In Studio

Most changes need no Studio. For what only Studio can answer:

```bash
mise run live -- --only undo    # one phase or check; --list names them
mise run live                   # the default run, before a release
mise run live -- --compare      # the same jobs on Tart, the original and Roblox's own server
```

It builds, opens a test place in a Studio window of its own, and leaves nothing behind, also after Ctrl+C. Your own windows and
plugins stay as they are. `--keep` leaves the window open, which saves the next run some 6 s. `--trace` writes down every
message between Studio and the server. On a Mac it says what to install and open.

A built server is picked up by itself: the background process restarts once no call is running. Open chats keep the old
one until a new session. Copy `Tart.rbxmx` to Studio's plugins folder, and Studio reloads it.
