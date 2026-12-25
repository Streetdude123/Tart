# Four products: evidence

Tart, Gizmo, Roblox's own Studio server and Chrrxs' on the same jobs. `node server/scripts/agent-bench/run.mjs` opens a Studio window of its own, runs them, and leaves nothing behind. It needs Gizmo in `~/Gizmo`, "Enable Studio as MCP server" on, and `npm install --ignore-scripts @chrrxs/robloxstudio-mcp@3.7.0` in `.local/chrrxs`. [EVIDENCE.md](EVIDENCE.md) has the earlier comparison of Tart with Gizmo alone.

| Step | State | Evidence |
|---|---|---|
| 1 Claim | done | Tart may be called cheaper or quicker than one of the others if it gets at least as many answers right, and the 95% range over tasks of what the other takes is above 1.15 times as much. Smallest difference that matters: 15%. |
| 2 Axes | done | Those of EVIDENCE.md, and who the job comes from: `harbor` (Tart was improved on these), `gizmo` (rebuilt from Gizmo's README), `rivals` (what Roblox's and Chrrxs' servers say they are good at). |
| 3 Cases | done | Below. Prompts and checks were committed before any product was tried on them. |
| 4 Measure | open | |
| 5 Red | open | |
| 6 Noise floor | open | |
| 7 Read | open | |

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
- Gizmo's and Chrrxs' plugins stay out of playtests that aren't theirs. Tart's runs in all of them, as it does the judging.
- An agent that gets an answer in fewer requests pays less for what earlier runs cached. "Cost from cold" takes that out: it is what the run would have cost had nothing been cached before it.
