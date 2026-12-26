---
name: tart-optimization
description: Profile and verify performance changes in Roblox Studio with Tart. Use for a laggy game, frame spikes, slow scripts, stutter, or a request to measure and optimize a live place.
---

# Optimize a Roblox game with Tart

Find the workload that misses the target, measure it, and compare the smallest useful fix under the same conditions. Keep the behavior callers rely on. Use the full-game sweep only when the request needs discovery across systems.

## Focused pass

1. **Workload and target.** Use the place, flow, device or client count the user named. Ask only when a missing detail changes the load or the success condition. Read `optimization_ledger { action = "read" }` to reuse measurements and skip rejected fixes.
2. **Cause, when it isn't known.** Call `profile_scripts {}` while the laggy flow runs; a playtest it starts itself has only an idle player. It checks the server and one client and lists what is over its limit, worst first. Its numbers are Studio's on this computer, drawing is judged against phone guidance, and finding what draws briefly hides parts on the test client. UI layout and animation time aren't in it, so finding no cause doesn't clear those. Next, by cause:
   - Scripts: `observe` with `autoSections` on the script it names, or `targets` for a known function. Freezes: `observe`, then shape 9 in [the scan checklist](references/scan.md#what-makes-code-slow).
   - Network: shape 6 there, and [antipatterns 13 and 14](references/antipatterns.md). Physics: shape 8.
   - Drawing: simplify, merge or stream the models it names. Interface: fewer visible elements in the ones it names. Memory: the first readout below.
3. **Baseline under that load.** Idle measures idle cost. `profile_scripts` with `observe` when the flow is already running. If it needs setup, input or coordination, schedule those plus `tart.Profile.Observe` in one `run_timeline`. Record flow, client count and capture settings. Startup problems (start with `ready: false`, or the wait skips them), or many systems at once: [full-game sweep](references/full-game-sweep.md).
4. **Rank and measure.** Self time, p95, worst frames. Check what else ran in a slow frame before blaming the named function. `count_lines` and `lint_hotpaths` shortlist scripts; the baseline says what's worth fixing. Read Rojo source from disk and trace every affected caller. Both modes list the busiest Luau functions unasked; `autoSections` adds exact call counts; `targets` and `sections` when you know what to measure.
5. **One candidate.** Prefer cutting how often or how much work runs. Trace return shapes, state, side-effect order, timing and errors. Changes crossing functions or files, altering data shapes or replacing a system get explained and agreed before writing. Compare in one `run_timeline`: stage in the playtest, warm both, `tart.Profile.Hammer` and `Compare`, check `tart.Equiv.Check`, drift and server errors. Same inputs and load for both. Report any difference.
6. **Hand over, then verify the real workload.** Report cost, change, before/after numbers, behavior and risk. All changed scripts go in one `playtest { action = "start", scripts = {...} }` for the user, small changes as `edits`. Once approved, `apply_fix` with a game-VM check comparing old and new; it rolls back if anything fails. Re-observe at the same load. Revert a candidate whose gain disappears under real load, and write the outcome to the ledger.

## Batching

- Up to eight known `targets`, plus `sections` and `autoSections`, in one `profile_scripts` call. `sections` and `autoSections` measure during `observe` or `targets`, so pass one of those too.
- Setup, events and assertions answering one question go in one `run_timeline` (blocking setup or `ctx:Await` for dependencies). Several facts from one DataModel: one `run_luau` returning a table.
- Keep separate: the baseline that picks a target, the comparison that judges a candidate, and approval to apply. Each changes what happens next.

## Example: two known targets

`setup` returns a closure that runs repeatedly in the game VM. Use real module, args and call rate.

```json
{
  "where": "server",
  "name": "inventory-before",
  "targets": [
    {
      "label": "Inventory.FindSlot",
      "setup": "local Inventory = require(game.ServerScriptService.Inventory)\nlocal items = { 'A', 'B', 'C' }\nreturn function() return Inventory.FindSlot(items, 'C') end",
      "calls": 120,
      "seconds": 2
    },
    {
      "label": "Inventory.CountSlots",
      "setup": "local Inventory = require(game.ServerScriptService.Inventory)\nlocal items = { 'A', 'B', 'C' }\nreturn function() return Inventory.CountSlots(items) end",
      "calls": 120,
      "seconds": 2
    }
  ]
}
```

## Readouts and prerequisites

- Growing memory: `profile_scripts { memory = 10 }` ranks scripts by growth, with the removed instances they still hold. Fix `steady` rows first; `only in the 1st half` is usually a one-time load. Slow leaks need a longer window, and the leaking flow has to run during it.
- `Profile.Compare` decides whether a candidate is better; its limits are in [candidate workflow](references/candidate-workflow.md#step-10--benchmark-compare-prove-one-timeline). Then the observed workload has to get better too: [when to keep it](references/candidate-workflow.md#keep-it-only-if-the-game-feels-it).
- Check the target actually ran. Missing labels, errors or implausibly small timings mean setup or an early return broke the capture. Realistic inputs, reset mutated state, no external service calls in a hammer loop (profile local work alone or stub the effect).
- Named functions, `sections` and `autoSections` need no module in the place. Frames, scopes, heap and `Compare`'s times need LibMP; `installLibMP = true` inserts it (a place edit). Everything that reads or changes a script's Source, `sections` and `autoSections` included, needs Studio's script injection permission. `apply_fix` needs Rojo syncing the target file.

## References

| Need | Reference |
|---|---|
| Whole-game discovery, startup, labeling, multi-client baseline, ranking | [Full-game sweep](references/full-game-sweep.md) |
| Writing a `setup`, `sections` or capture code, reading reports, cost that grows with uptime, full old-vs-new timeline | [Profiling how-to](references/profiling-howto.md) |
| Impact review, thresholds, candidate testing, apply and rollback | [Candidate workflow](references/candidate-workflow.md) |
| Reading a slow script: patterns, prices and fixes | [Antipatterns](references/antipatterns.md) |
| A result that looks wrong: missing labels, odd numbers | [Gotchas](references/gotchas.md) |
| Walking a capture yourself, or an engine scope you don't recognize (grep the scopes index for it) | [guide](references/libmp-guide.md), [API](references/libmp-api.md), [scopes](references/scopes/INDEX.md), [examples](references/examples/) |

Cross-context events: tart-timeline. Live module state: tart-debugging.
