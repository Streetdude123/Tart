# Agent benchmark: evidence

`node server/scripts/live/run.mjs --prepare` once, its plugins in Studio, `.local/live/TartLiveFixtureBench.rbxl` open, then `node server/scripts/agent-bench/run.mjs`. `--help` lists the rest.

| Step | State | Evidence |
|---|---|---|
| 1 Claim | done | Recommend Tart over the original Gizmo if it gets at least as many answers right and takes at least 15% fewer input tokens or 15% less wall time over a round of all tasks. Smallest difference that matters: 15%. |
| 2 Axes | done | Below. |
| 3 Cases | done | Below; expected values in `tasks.mjs`, worked out from `reset.luau` or reported by the running game itself. |
| 4 Measure | open | Needs the real Studio. Raw records: `results.jsonl` and `transcripts/` in the run's folder; every number comes from `run.mjs --report DIR`. |
| 5 Red | edit tasks done, game tasks open | `run.mjs --sim --scripted`: 8 of 8 right agents pass, 8 of 8 wrong ones fail. The four game tasks' checks are tested on made-up reports in `../test-agent-bench.mjs`; `run.mjs --scripted` in the real Studio finishes this step. |
| 6 Noise floor | open | The spread of the three whole rounds, which the report prints beside each median. |
| 7 Read | open | Three best and three worst transcripts. |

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
