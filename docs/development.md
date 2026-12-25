# Changing Tart

Once per clone: `rokit install`, `npm ci` and `mise trust`. After that:

```bash
mise run quick           # while you edit: what your change can break, against the last commit, or main when all is committed
mise run quick Links     # tests by name or file: plugin, server and simulator
mise run check           # before you commit: builds and tests what changed since it last passed
mise run -f check        # everything; add -c to go on after a failure
```

`quick` leaves out tests that start a whole server or Studio when quicker ones load what you changed, and names them;
`--all` adds them. It finds what a test uses from the paths written in the code (`server/scripts/uses.mjs`), so write
them as literals. When nothing names a changed file, it runs everything.

The full check is bound by the processor: 120 seconds of its time, a third of it Node servers starting. Another order,
one shared runner or limit, and Node's compile cache made no difference that could be measured.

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
node server/scripts/live/run.mjs --prepare        # once: builds a test place and plugins, and says what to install
node server/scripts/live/run.mjs --only undo      # one phase or check; --list names them
node server/scripts/live/run.mjs                  # the default run, before a release
```

Use only the test window it asks for. The plugin connects to every open window, someone's real game included.

A built server is picked up by itself: the background process restarts once no call is running. Open chats keep the old
one until a new session. Copy `Tart.rbxmx` to Studio's plugins folder, and Studio reloads it.
