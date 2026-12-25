# Profiler and playtest gotchas

Open this reference when a result looks wrong.

- **Worst frame is nowhere near your label** → the spike is physics, GC, rendering or another
  script. Say so; don't optimize the thing you were asked about if it isn't the thing.
- **The game hitches every time you capture** → the snapshot or the walk landed in one frame. See
  [Capturing without costing frames](profiling-howto.md#capturing-without-costing-frames).
- **Observe shows nothing script-shaped** → nobody was playing during the window, or the load
  driver hadn't started yet. Put the `Observe` a second after the `Wander` events begin.
- **`autoSections` shows `?` for calls** → the row says why. A function on one line, or one that starts
  with a `while` or `repeat` loop, has no line that runs once per call; its time is still sampled.
- **Calls are 0 but there's time** → the function was already running when the window opened.
- **Equiv reports differing error messages on probes only** → the two versions fail the same
  inputs differently (`attempt to iterate over nil` vs `attempt to get length of nil`). Behaviour
  change on bad input; usually fine, always in the report.
- **No labels in the report** → the function never ran (setup errored, check the load line), the
  label has a typo, the capture evicted it (load longer than frameLimit), or the scope was in a
  context you didn't capture (`where`). In Play Solo server and client share a process, so
  LibMP's scopes hold both sides whatever `where` is. Sampled functions and call counts are only `where`'s.
- **`$Script` dominates** → un-labelled Luau. The list of sampled functions names it.
- **Heap climbs every run and never drops** → leak. `profile_scripts { memory = 10 }` names the script. Look for connections not disconnected, tables keyed by
  instances that are gone, `Clone()` without `Destroy()`. Profile the *cleanup* path too.
  Frame time that climbs with uptime: [how to measure it](profiling-howto.md#cost-that-grows-with-uptime).
- **LibMP won't load** → wrong version for this Studio build (`IsBackendReady()` false), or it was
  pasted into a script with script analysis on and Studio truncated it. Get the release file.
- **Capture too big** → lower `frameLimit`, or fewer threads' worth of work in the frame (stop
  other test clients).
- **Playtest restart lost state** → `playtest` with `scripts` and `apply_fix` restart a running one. Warn the
  user first if they had something set up in it.
- **Studio's copy of the script isn't the one on disk** → `search_scripts { drift = true }` before
  you read lines for `sections`; line numbers must match what Studio has.
- **The function is a method on an object** → `setup` builds or fetches the object and returns a
  closure: `return function() obj:Method(args) end`.
- **Time is in a yield** → profiler scopes end at yields. `tart.Bench.Run` for wall time; profile the
  non-yielding pieces separately.
- **Numbers look impossibly small** → the function early-returned on your fake data. Check that
  `sections` inside it show runs.
- **Labels exist but record nothing** → an unbalanced `debug.profilebegin`/`profileend` pair
  (begin outside a time gate, end inside). It corrupts the scope stack and zeroes every label in
  that script. Grep for a begin and its matching end sitting at different indent levels.
- **`FindTimerId` returns `0` when it finds nothing, and `0` is truthy in Luau** →
  `FindTimerId(x) or fallback` silently takes the `0`. Compare against `0` explicitly; IDs start at 1.
- **`$Script` is not the only script scope — you usually get the real names.** Some LibMP builds
  report `Script_<ScriptName>` per script (self and inclusive time, `n`, worst frame), which is the
  fastest way to rank scripts and far better than guessing from the source. Look for a `Script_`
  row *before* concluding the capture has no script attribution, and read `n` as well as time: a
  name that aggregates many clones of one script tells you the script is instantiated more than
  once — check how many copies are live before optimising the code inside a single one.
- **The Developer Console pollutes every capture** → `::DevConsoleMaster`, `::Commit` (up to 15 ms),
  `Typesetter::shape` and `fillGuiVertices` all appear in the top rows. Ask for it to be closed
  before capturing.
