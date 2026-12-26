// The speed table every pull request carries: this checkout against the commit it left main at.
//
//   mise run bench-pr [base]      base: a branch or commit, origin/main unless you say otherwise

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { measure } from "./bench-latency.mjs";
import { SPEED_HEADER } from "./check-pr.mjs";
import { REPO } from "./uses.mjs";

const run = (command, args, options = {}) => execFileSync(command, args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }).trim();
const git = (...args) => run("git", args);

const base = git("merge-base", process.argv[2] ?? "origin/main", "HEAD");
const worktrees = join(REPO, ".local", "wt");
mkdirSync(worktrees, { recursive: true });
// Inside the repo, so that the old build finds node_modules.
const folder = mkdtempSync(join(worktrees, "bench-"));
let before;
let after;
try {
	git("worktree", "add", "--detach", folder, base);
	run(process.execPath, ["--run", "build"], { cwd: join(folder, "server") });
	console.error("measuring both builds, about a minute; leave the computer alone meanwhile");
	[before, after] = await measure([folder, REPO].map((root) => join(root, "server", "dist")));
} finally {
	git("worktree", "remove", "--force", folder);
}

const short = (commit) => git("rev-parse", "--short", commit);
const changed = git("status", "--porcelain", "--untracked-files=no") ? " with uncommitted changes" : "";
console.log(`\`${short(base)}\` against \`${short("HEAD")}\`${changed}, on ${process.platform}, Node ${process.version}\n`);
console.log(`${SPEED_HEADER}\n|---|---:|---:|---:|`);
for (const [name, { p50 }] of Object.entries(after)) {
	const was = before[name].p50;
	const change = (p50 / was - 1) * 100;
	console.log(`| ${name} | ${was.toFixed(2)} | ${p50.toFixed(2)} | ${change < 0 ? "" : "+"}${change.toFixed(0)}% |`);
}
