# Tart against Gizmo alone: evidence

The first comparison, of 2026-12-24. [FOUR-WAY.md](FOUR-WAY.md) is the current one, with how to run it. What is below about method was so for these three series; `run.mjs` has changed since.

| Step | State | Evidence |
|---|---|---|
| 1 Claim | done | Recommend Tart over the original Gizmo if it gets at least as many answers right and takes at least 15% fewer input tokens or 15% less wall time over a round of all tasks. Smallest difference that matters: 15%. |
| 2 Axes | done | Below. |
| 3 Cases | done | Below; expected values in `tasks.mjs`, worked out from `reset.luau` or reported by the running game itself. |
| 4 Measure | done, but for slow-script | Three series of 7 tasks with both products, below. Raw records: [records](records), one folder per series, as `publish.mjs` copied them: without pictures, thinking, and what is only about the computer they were made on. Every number comes from `run.mjs --report DIR`, which says the same of these copies. |
| 5 Red | done | `run.mjs --sim --scripted`: 8 of 8 right agents pass, 8 of 8 wrong ones fail. The four game tasks' checks are tested on made-up reports in `../test-agent-bench.mjs`; in the real Studio, `run.mjs --scripted` tells right from wrong for all 7 tasks and both products. |
| 6 Noise floor | done | About 7%: what the unchanged original's mean cost moved between series 1 and 2. Also the spread of the three whole rounds, which the report prints beside each median. |
| 7 Read | done | What the dearest runs had in common is below. |

## Results

Medians of whole rounds, `claude-sonnet-5-6` at medium effort, 2026-12-24. The original is `f75f022` throughout.

| | 1: original | Tart `d211115` | 2: original | Tart `c6a8275` | 3: original | Tart `116e2a4` |
|---|---|---|---|---|---|---|
| rounds | 3 | 3 | 3 | 3 | 5 | 5 |
| right answers | 21 of 21 | 21 of 21 | 21 of 21 | 21 of 21 | 35 of 35 | 35 of 35 |
| input tokens | 301k | 274k (-9%) | 257k | 244k (-5%) | 279k | 215k (-23%) |
| cost | $0.427 | $0.426 (0%) | $0.391 | $0.364 (-7%) | $0.391 | $0.318 (-19%) |
| wall time | 171 s | 166 s (-3%) | 165 s | 155 s (-6%) | 165 s | 177 s (+7%) |
| left a playtest running | 3 runs | none | 3 runs | none | 5 runs | none |

**The claim holds on input tokens in series 3, and on neither measure in series 1 and 2.** Round by round, series 3 took 15, 48, 36, 30 and 14% fewer. Wall time went from 16% less to 51% more.

The tasks aren't held out: the dearest runs of one series changed Tart before the next, on the same tasks. The changes are to how any reply is made and not to what these tasks need, but only new tasks could show how much of the gain carries over. [Twelve new ones](FOUR-WAY.md) have since: the lead over Gizmo is about the same on them.

- After series 1: agents asked for the largest reply before knowing what was in it, and one library's source filled it. They are no longer offered the choice, and long strings share a reply's room.
- After series 2: a script that failed lost the answers of the calls before it, and a playtest run had no `data`, so agents did both again.
- After series 3, not measured: a client can be asked for by its player's name. Agents did that in 3 of 11 two-player runs, first without a word reaching client 1, then refused.

Not settled here: `slow-script`, which the later benchmark has, and what pictures cost or save. Both need the display on. The original's agents asked for a picture in 1 of 77 runs, Tart's in 19 of 77 (`fix-shop-ui`, `ground-crates` and `gift-two-players`), where nearly every one was refused.

## Axes

| Axis | Values | Where it comes from |
|---|---|---|
| Needs a running game | no, solo, two players | the products differ most in playtests (`src/plugin/Playtest`) |
| What is asked | read, change | the README's suites have both |
| Where the answer is | place, script source, live module, client screen, profile | the tools an agent has |
| Easy wrong answer | see the table | mistakes seen in `assets/benchmarks/x01` and in agents' use of `require` in a playtest |

## Cases

All of them are made up, on one small harbor game, in the words a developer would use.

| Task | Game | Asked to | Answer is in | Easy wrong answer | Judged by |
|---|---|---|---|---|---|
| count-harbor | no | read | place | counts a folder as a part | known counts and names |
| fix-pricing | no | change | script source | misses the second of two bugs | running the fixed modules on 60 sales |
| ground-crates | no | change | place | ignores that a crate stands on its end | each crate's CFrame, and nothing else changed |
| fix-shop-ui | no | change | place | overlooks a button sized by scale | layout worked out from the properties, and nothing else changed |
| live-round | solo | read | live module | a fresh copy's defaults | what the game itself reported |
| gift-two-players | two | read | server and a client's screen | the giver's screen, or a run with one player | what the game itself reported |
| negative-bait | solo | read | server | works the numbers out without trying | what the game itself reported |
| slow-script | solo | read | profile | the script with the deepest loops | known culprit, and the game ran |

The first four are there so that the original has as good a chance as Tart.

## Fairness

- Both products get the same prompts, model, effort, turn limit, neutral server name and default system prompt; no skills, no settings, no other tools.
- They take turns going first. Before each run the place is rebuilt, both servers restart and forget what they kept, and each answers one call.
- Both plugins are loaded in Studio. The original's runs in playtests only on its own turns, since its dead connections can stop Studio's HTTP; Tart's runs in all of them, which can only cost the original time (under 0.1 s a start).
- Tart's own build resets and reads the place for both, before and after the agent's time, which isn't counted.
- The game reports its own random values over HTTP to the harness, so no product's reading of them is the reference.
- Simulator runs only test the harness. Their token and time numbers mean nothing.
