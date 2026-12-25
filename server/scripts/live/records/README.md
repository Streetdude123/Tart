# Live runs of 2026-12-25

`mise run live` against Studio 0.752.400. The first two logs are runs of every check, by-hand ones aside, at work in progress; both had failures.

| Tart | Result | Log |
|---|---|---|
| `8b70603` | 99 passed, 3 failed: `lag-remote-function`, `lag-rebuilt-model`, `lag-kept-instances` | [full-1](2026-12-25-full-1.log) |
| `97b050d` | 101 passed, 1 failed: `lag-rebuilt-model`. Then the original's `killed` phase: 1 passed, 2 failed, both on links left after it | [full-2](2026-12-25-full-2.log) |
| `97b050d` with edits | lag checks only: 16 passed | [lag](2026-12-25-lag.log) |
| `32e81c1` | failed: `timeline-ends` and `one-at-a-time` (the checks' own mistakes), `shots`, `lag-rebuilt-model`, `play-again`, `boot-order`, and the clean-up after `killed` | not kept |
| `7c1f02a` | `--full`: 82 passed, 1 skipped for want of React. Then `lag-rest,again,turns,starts,recovery,server-off`: 17 passed | not kept |

- `play-again` failed once because Studio ended a multiplayer test 4 ms after it began. `7c1f02a` starts such a test again, which is tested against the stand-in only: it never happened again.
- `boot-order` failed once on a link left after a stop. Nobody knows why, and 10 more starts didn't show it.
- `conditions`, `undo-engine` and `killed` weren't run again on `7c1f02a`.
