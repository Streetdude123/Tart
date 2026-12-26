# Four products: evidence

Tart, Gizmo, Roblox's own Studio server and Chrrxs' on the same jobs. `run.mjs` opens a Studio for each run, and leaves nothing behind. It needs Gizmo in `~/Gizmo`, "Enable Studio as MCP server" on, and `npm install --ignore-scripts @chrrxs/robloxstudio-mcp@3.7.0` in `.local/chrrxs`. [EVIDENCE.md](EVIDENCE.md) has the earlier comparison of Tart with Gizmo alone.

The commands on this page run in this folder. `run.mjs` has twenty more tasks since, so name the twenty of this page, and raise the limit of $10 for five rounds:

```bash
node run.mjs --repeats 5 --limit 40 --out DIR --tasks count-harbor,fix-pricing,ground-crates,fix-shop-ui,live-round,gift-two-players,negative-bait,slow-script,packages-audit,unused-tokens,build-gate,modern-calls,speed-on-client,settled-drop,startup-error,click-order,mosaic-picture,rename-function,watch-payroll,one-crate
```

## Result

Twenty tasks, five times each, 400 runs in five rounds by Claude Sonnet 5.6 at medium effort, December 2026. Times as much as Tart, the middle over tasks and the 95% range over tasks:

| | Gizmo | Roblox | Chrrxs |
|---|---|---|---|
| right answers (Tart: 100 of 100) | 99 of 100 | 100 of 100 | 99 of 100 |
| cost | 1.32 (1.09 to 1.62) | **3.21 (2.61 to 3.90)** | **1.87 (1.49 to 2.32)** |
| cost from cold | 1.27 (1.09 to 1.49) | **2.71 (2.35 to 3.08)** | **1.48 (1.26 to 1.70)** |
| time | 1.25 (1.05 to 1.55) | **1.41 (1.22 to 1.66)** | 1.19 (1.08 to 1.31) |
| cost, 9 tasks with a running game | **1.86 (1.42 to 2.57)** | **4.09 (3.26 to 5.35)** | **2.26 (1.72 to 3.01)** |
| time, 9 tasks with a running game | **1.59 (1.18 to 2.29)** | **1.57 (1.18 to 2.07)** | 1.24 (1.03 to 1.41) |
| cost, 11 tasks in edit only | 0.99 (0.88 to 1.11) | **2.63 (2.02 to 3.28)** | **1.61 (1.18 to 2.07)** |
| cost, the 12 tasks Tart was never improved on | 1.34 (1.05 to 1.79) | **3.23 (2.40 to 4.24)** | **1.92 (1.37 to 2.64)** |

Bold is what the claim below allows to be said:

- Tart is cheaper and quicker than Roblox's server, and cheaper than Chrrxs'.
- Against Gizmo it is cheaper and quicker where the game has to run, and no different in edit. Over all tasks together the lead isn't sure enough to claim.
- Quicker than Gizmo or Chrrxs overall is likely, and not shown.
- No product gets more right than another: these tasks are too easy for this model to tell them apart by that.

What these numbers don't cover: one model, one small game, one computer, Studio of one week, and agents without the skills that come with Tart and Gizmo.

| Step | State | Evidence |
|---|---|---|
| 1 Claim | done | Tart may be called cheaper or quicker than one of the others if it gets at least as many answers right, and the 95% range over tasks of what the other takes is above 1.15 times as much. Smallest difference that matters: 15%. |
| 2 Axes | done | Those of EVIDENCE.md, and who the job comes from: `harbor` (Tart was improved on these), `gizmo` (rebuilt from Gizmo's README), `rivals` (what Roblox's and Chrrxs' servers say they are good at). |
| 3 Cases | done | Below. Prompts and checks were committed before any product was tried on them. |
| 4 Measure | done | The command above. Raw records: [four-way-full](records/four-way-full), and [four-way-fresh](records/four-way-fresh) for the tasks that were run again (below). The numbers against Gizmo and Roblox are `run.mjs --report records/four-way-full`, those against Chrrxs `--report records/four-way-full,records/four-way-fresh`. The row of 12 tasks is the same sum without `harbor`. Everything together cost $37.48. |
| 5 Red | done | `run.mjs --scripted`: on each of the twenty tasks a scripted agent that is right passes and one that is wrong fails, in the real Studio. |
| 6 Noise floor | done | From round to round, what each product costs beside Tart moves by at most 11% either way (Gizmo 1.15 to 1.40, Roblox 2.83 to 3.33, Chrrxs 1.75 to 2.00), which is under the 15%. Tart on seven tasks run twice over, unchanged: 6% apart. The ranges over tasks are wider, since products differ by task far more than by chance. |
| 7 Read | done | Below. |

## Tart since then

Everything above is about Tart 79e5d4e. On 26 December 2026 Tart f35a989 did the same twenty tasks again, twice each, and got 40 of 40 right. The other three weren't run again. Times as much as Tart f35a989, the middle over tasks and the 95% range over tasks:

| | Tart 79e5d4e | Gizmo | Roblox | Chrrxs |
|---|---|---|---|---|
| cost | 1.17 (1.02 to 1.35) | 1.58 (1.25 to 2.07) | 3.85 (3.24 to 4.54) | 2.20 (1.89 to 2.54) |
| cost from cold | 1.13 (1.03 to 1.25) | 1.46 (1.22 to 1.79) | 3.11 (2.74 to 3.52) | 1.67 (1.50 to 1.87) |
| cost, 9 tasks with a running game | 1.19 (0.98 to 1.42) | 2.33 (1.63 to 3.46) | 5.13 (4.49 to 5.92) | 2.70 (2.38 to 3.06) |
| cost, 11 tasks in edit only | 1.16 (0.96 to 1.44) | 1.15 (0.97 to 1.37) | 3.04 (2.50 to 3.69) | 1.86 (1.52 to 2.27) |
| cost, the 12 tasks this update wasn't tuned on | 1.13 (0.93 to 1.40) | 1.60 (1.17 to 2.32) | 3.95 (3.15 to 4.90) | 2.27 (1.82 to 2.80) |

- **Against the older Tart** the lead isn't sure enough to claim on these tasks, by the rule in step 1. Most of it comes from a few tasks: `unused-tokens` costs 0.4 times as much as before, `speed-on-client` 1.5 times.
- **Two rounds on another day** are weaker than five rounds side by side, though model, Claude Code and Studio were the same versions.
- **Time isn't compared.** The twenty tasks took 403 s, and 373 s before. A Roblox game was running on the computer, and the same playtest in `live-round` took 6.7 s instead of 4.6. Versions 268c54f and f35a989, run in turn under that load, started playtests equally fast (medians of three: 7.3 s and 6.8 s).
- **Records:** [four-way-tart-2](records/four-way-tart-2).

### On tasks it was never tuned on

Tart 268c54f and b3fec04 did eight tasks of `tasks-played.mjs`, twice each, one version after the other on the same computer, model and Studio, with a Roblox game running during both. All 32 answers were right.

| Whole round of 8 tasks | 268c54f | b3fec04 |
|---|---:|---:|
| cost from cold | $0.774 | $0.587 |
| cost | $0.670 | $0.470 |
| input tokens | 600k | 403k |
| output tokens | 22.7k | 17.3k |
| wall time | 406 s | 339 s |
| tool calls | 47 | 40 |
| failed calls | 6 | 2 |
| pictures | 28 | 13 |

- **The claim:** b3fec04 costs 0.77 times as much from cold, the geometric mean over tasks, with a 95% range over tasks of 0.68 to 0.87. No task cost more. Cost from cold was the measure chosen before the runs.
- **Kept apart:** Tart was changed while reading runs of fourteen other tasks, and checked on six more. These eight were run only at the end, once for each version.
- **What it doesn't show:** seven of the eight need a running game, so it says little about work in the editor alone. It is two rounds, not five. The other three products never did these tasks, so none of it carries over to the table above.
- **Records:** [played-before](records/played-before) and [played-after](records/played-after). `run.mjs --report records/played-after` gives the numbers.

## The twelve new cases

| Task | From | Game | Answer is in | Easy wrong answer | Judged by |
|---|---|---|---|---|---|
| packages-audit | Gizmo's h01 | no | script sources | counts a Script as a module | totals added up from the table that builds it |
| unused-tokens | h02 | no | style rules and a script | overlooks the script | known list |
| build-gate | h03 | no | place | leaves it unturned | where the parts reach, what the welds join, and nothing else changed |
| modern-calls | h05 | no | script sources | misses one of four calls | running the modules with a clock of their own, where a deprecated call throws |
| speed-on-client | h07 | solo | a client's screen | the text from before | what the game reported |
| settled-drop | h09 | solo | physics | where the platform stands in edit | what the game reported, and nothing left behind |
| startup-error | rivals | solo | output | the script that called it | what the game reported |
| click-order | rivals | solo | a client's screen | goes round the button | what the game reported, and that a real click came first |
| mosaic-picture | rivals | no | colors, or a picture of them | another picture | known picture |
| rename-function | rivals | no | script sources | takes a saved id along | the sources, word for word outside comments |
| watch-payroll | rivals | solo | arguments of a running function | a guess | what the game reported |
| one-crate | rivals | no | place | the size most crates have | known size |

## How each is set up

| | Started with | Kept from an agent |
|---|---|---|
| Tart, Gizmo | their own server, code mode | nothing |
| Roblox | `mcp.bat`, as its docs give it | what costs money, uploads, or reaches another place |
| Chrrxs 3.7.0 | `--compact`, which its README gives for coding agents | the same |

- Claude Code loads tools the way it does for anyone: most descriptions only once an agent looks for them. Loading all of them up front instead takes 44,102 tokens for Roblox's server rather than 8,261, and 22,208 for Chrrxs' rather than 4,843.
- Before each run the place is rebuilt by Tart's own build, whose time isn't counted, and an agent's transcript says what it had.
- A run's Studio has the plugin of the product that is tried, and Tart's, which does the judging. In the five rounds one Studio had all of them, and Gizmo's and Chrrxs' stayed out of playtests that weren't theirs.
- An agent that gets an answer in fewer requests pays less for what earlier runs cached. "Cost from cold" takes that out: it is what the run would have cost had nothing been cached before it.

## What reading the runs showed

**An error of the benchmark, corrected.** Studio keeps its output while it is open, and all 400 runs shared one window. 26 of Chrrxs' runs, over seven tasks, read lines that earlier runs of any product had written; its `startup-error` rose from $0.03 to $0.12 round by round. Five runs of Gizmo's and five of Tart's got a few such lines, and one of Roblox's 9,000 characters of Tart's. Now each run has a Studio opened for it, with only its own product's plugin and the judge's. All five runs of those seven tasks were done again for Chrrxs, a rule set before any of them ran, and for Tart to see what the change does by itself. None of the 70 read anything older than itself. Chrrxs' cost over all tasks went from 2.02 to 1.87 times Tart's. The few of Gizmo's and Roblox's, and Tart's beside them, were left as they were.

**A limit that stayed.** Claude Code saves a reply that is too long to a file, and these agents had nothing to open one with. That took place in all `slow-script` runs of Roblox's and Chrrxs', and in 11 others over three tasks. Without `slow-script`, Chrrxs' cost with a running game goes from 2.26 to 2.14, and no other number above moves by more than 5%.

| Run | What happened | Class |
|---|---|---|
| startup-error, Chrrxs 5 (18 times Tart) | read 50,000 characters of old output | the benchmark's error, run again |
| click-order, Gizmo 1, 2, 3 and 5 (up to 5 times) | `input:Click(button)` clicks at 0, 0 without an error, since it takes a position; only a skill of Gizmo's says so | real |
| click-order, Gizmo 4 (wrong) | the same, and the agent gave up and said so | real |
| count-harbor, Chrrxs 4 (wrong) | the agent listed all parts, then miscounted a boat by one | real, the model's |
| live-round, Roblox 2 (7 times) | 14 turns: a skill of 17,000 characters, then a breakpoint that logs | real |
| live-round, Gizmo 1 (162 s) | `vm = "game"` fails with "payload must be a ModuleScript", and a call then hung for two minutes | real; it fails with Gizmo alone in Studio, too |
| unused-tokens, Chrrxs 5 (half of Tart) | short, exact reads, where Tart's agent printed whole scripts | real |
| speed-on-client, Tart 5 (cheapest) | one call that set the speed and read the label | real |

No run broke. Gizmo's playtest was still running after `gift-two-players` in all five rounds, and Chrrxs' after `live-round` in three of ten.

**Where Tart is worst:** `unused-tokens`, where Chrrxs takes half as much, `fix-shop-ui`, where Gizmo is twice as quick, and `rename-function`, where Gizmo takes a fifth less.

An earlier round of 80 runs was set aside whole: restarts of Gizmo's bridge had written errors into the output that others read.
