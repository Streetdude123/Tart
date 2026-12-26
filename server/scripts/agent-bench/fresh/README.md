# Fresh agents: how a first hour with Tart goes

Four small Rojo games, each with one thing wrong, and one new headless agent for each (`claude-sonnet-5-6`, medium effort). They get ordinary file tools, Tart, and a request in a player's words. They don't get a guide. What fails for them is what Tart should make impossible.

| 2026-12-25 | Tart as of | Tart calls | failed | time, summed | cost |
|---|---|---|---|---|---|
| [trial 1](records/trial-1) | 06:19 | 43 | 14 | 1,126 s | $0.96 |
| [trial 2](records/trial-2) | 06:44 | 44 | 10 | 911 s | $0.81 |
| [trial 3](records/trial-3) | 07:12 | 26 | 3 | 823 s | $0.61 |

- **One run of each job per trial**, so a single slow agent moves a total: 516 s of trial 3 is the one on JumpPad.
- **The jobs aren't held out.** What failed in one trial was changed in Tart before the next, on the same four jobs.
- Tart changed again after trial 3, and that wasn't measured.
- A call counts as failed when it is an error or its reply holds one, by the pattern in `score.mjs`.

Run it on Windows, in this folder, after `mise run live -- --prepare`, which makes the build of Tart they get.

```bash
node make.mjs GAMES          # the four games, each in a folder of its own
node ask.mjs GAMES OUT all   # opens Studio, and spends about a dollar
node score.mjs OUT           # `node score.mjs records/trial-3` ends with the last row's totals
```
