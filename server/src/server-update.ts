import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, utimesSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { log } from "./config.js";

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const isOff = process.env.TART_GIT === "off";
const isClone = () => !isOff && existsSync(join(ROOT, ".git"));
const GIT_TIMEOUT_MS = 15_000;
// The panel waits five minutes for the whole update.
const BUILD_TIMEOUT_MS = 270_000;
const RENAME_TRIES = 30;

// An MCP client can spawn this process with a bare PATH, so "git" alone often isn't found even
// though it's installed. TART_GIT wins; otherwise the usual Windows installs are tried.
const GIT_CANDIDATES = [
	process.env.TART_GIT,
	"git",
	...(process.platform === "win32"
		? [
				join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "cmd", "git.exe"),
				join(process.env.LOCALAPPDATA ?? "", "Programs", "Git", "cmd", "git.exe"),
			]
		: []),
].filter((candidate): candidate is string => Boolean(candidate));

const findGit = async (): Promise<string> => {
	for (const candidate of GIT_CANDIDATES) {
		try {
			await run(candidate, ["--version"], { timeout: GIT_TIMEOUT_MS, windowsHide: true });
			return candidate;
		} catch {
			// next
		}
	}
	throw new Error("git isn't on this process's PATH; set TART_GIT to git.exe");
};
let found: Promise<string> | undefined;
// Looked for only once somebody needs it: a failure nobody waits for ends the process.
const gitBinary = (): Promise<string> => (found ??= findGit());

/** Why git can't be used here, or undefined when it can. Shown in the panel instead of a silent "not a checkout". */
export async function gitProblem(): Promise<string | undefined> {
	if (isOff) return "TART_GIT is off";
	if (!isClone()) {
		return `${ROOT} isn't a git clone (an npx cache?) -- install from a clone, see docs/plugin-updates.md`;
	}
	try {
		await gitBinary();
		return undefined;
	} catch (err) {
		return (err as Error).message;
	}
}

export interface ServerUpdate {
	from: string;
	to: string;
	commits: number;
}

/** The commit this process was started from, so a later checkout change can be reported as "restart needed". */
export const runningCommit = headCommit();

export async function headCommit(): Promise<string | undefined> {
	if (!isClone()) return undefined;
	return git("rev-parse", "HEAD").catch(() => undefined);
}

async function git(...args: string[]): Promise<string> {
	const { stdout } = await run(await gitBinary(), args, { cwd: ROOT, timeout: GIT_TIMEOUT_MS, windowsHide: true });
	return stdout.trim();
}

/** For what writes files: stopped halfway, it would leave a half-written checkout. */
async function gitUntimed(...args: string[]): Promise<void> {
	await run(await gitBinary(), args, { cwd: ROOT, windowsHide: true });
}

let fetched: { at: number; done: Promise<unknown> } | undefined;

/** Windows connect several at once after a restart, and again after each drop. */
function fetchUpstream(maxAgeMs: number): Promise<unknown> {
	if (!fetched || Date.now() - fetched.at >= maxAgeMs) fetched = { at: Date.now(), done: git("fetch", "--quiet") };
	return fetched.done;
}

/**
 * Whether the checkout this server runs from is behind its upstream, as of a fetch no older than `maxAgeMs`. Nothing is fetched into the
 * working tree here -- `git fetch` only updates remote-tracking refs -- and nothing is ever applied
 * without `applyServerUpdate`, which only runs off a click in the Studio panel.
 */
export async function pendingServerUpdate(maxAgeMs = 0): Promise<ServerUpdate | undefined> {
	if (!isClone()) return undefined;
	try {
		await fetchUpstream(maxAgeMs);
		const [from, to] = await Promise.all([git("rev-parse", "HEAD"), git("rev-parse", "@{u}")]);
		if (from === to) return undefined;
		const commits = Number(await git("rev-list", "--count", `${from}..${to}`));
		if (commits === 0) return undefined; // local is ahead, not behind
		return { from, to, commits };
	} catch (err) {
		log(`couldn't check for a server update: ${(err as Error).message}`);
		return undefined;
	}
}

let applying: { commit: string; done: Promise<string> } | undefined;

export function isApplyingServerUpdate(): boolean {
	return applying !== undefined;
}

/** Moves the checkout to the commit that was offered, and only that commit. A click during an update joins it. */
export function applyServerUpdate(approved: string): Promise<string> {
	if (applying) return applying.commit === approved ? applying.done : Promise.reject(new Error("another update is still being applied"));
	const done = update(approved).finally(() => (applying = undefined));
	applying = { commit: approved, done };
	return done;
}

/** Builds the new version in a worktree of its own, so whatever stops it before the swap costs nothing. */
async function update(approved: string): Promise<string> {
	const pending = await pendingServerUpdate();
	if (!pending) throw new Error("nothing to update -- this checkout already matches upstream, or upstream can't be reached");
	if (pending.to !== approved) {
		throw new Error("upstream moved since the update was offered; reconnect and approve the new one");
	}
	await requireUntouched(approved);

	// Inside .git it is on the checkout's own drive, which a rename needs, and git never lists it.
	const staging = resolve(ROOT, await git("rev-parse", "--git-path", "tart-update"));
	await discard(staging);
	mkdirSync(staging, { recursive: true });
	const attempt = mkdtempSync(join(staging, "v-"));
	const stage = join(attempt, "new");
	let isStranded = false;
	try {
		try {
			await gitUntimed("worktree", "add", "--quiet", "--detach", stage, approved);
			await buildIn(stage);
		} catch (err) {
			const { stderr, message } = err as Error & { stderr?: string };
			throw new Error(`the new version didn't build, so nothing changed: ${(stderr?.trim() || message).slice(-600)}`);
		}
		await requireUntouched(approved);
		const made = await run(await gitBinary(), ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], { cwd: stage, windowsHide: true });
		await swapIn(stage, join(attempt, "old"), outermost(made.stdout.split("\0").filter(Boolean)), () => gitUntimed("merge", "--quiet", "--ff-only", approved));
	} catch (err) {
		isStranded = err instanceof StrandedError;
		throw err;
	} finally {
		if (!isStranded) await discard(staging);
	}
	// The merge wrote the sources after the build was made from them, which would make the build look outdated.
	utimesSync(join(ROOT, "server", "dist", "index.js"), new Date(), new Date());
	log(`updated the server checkout to ${approved.slice(0, 8)} on request from Studio`);
	return `now at ${approved.slice(0, 8)}; the Tart bridge restarts itself onto it, and open chats need a new session`;
}

async function requireUntouched(approved: string): Promise<void> {
	const edited = await git("status", "--porcelain", "--untracked-files=no");
	if (edited) throw new Error(`this checkout has local edits, so it was left alone: ${edited.split("\n").map((line) => line.trim().replace(/^\S+\s+/, "")).slice(0, 5).join(", ")}`);
	const [head, shared] = await Promise.all([git("rev-parse", "HEAD"), git("merge-base", "HEAD", approved)]);
	if (head !== shared) throw new Error("this checkout has commits of its own, so it was left alone; merge upstream by hand");
}

async function buildIn(stage: string): Promise<void> {
	// Root `prepare` builds the server and the plugin; --ignore-scripts would skip it.
	// Same bare PATH problem as git above: npm sits beside this node, and rojo is usually Rokit's.
	const beside = dirname(process.execPath);
	// Elsewhere npm is a script for whichever node comes first.
	const own = process.platform === "win32" ? [process.env.PATH, beside] : [beside, process.env.PATH];
	const PATH = [...own, join(homedir(), ".rokit", "bin")].filter(Boolean).join(delimiter);
	// Windows may call it Path. Of two names that differ in case alone, Node passes on the one in capitals.
	await run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: stage, env: { ...process.env, PATH }, timeout: BUILD_TIMEOUT_MS, shell: process.platform === "win32", windowsHide: true });
	if (!existsSync(join(stage, "server", "dist", "index.js"))) throw new Error("npm ci made no server/dist/index.js");
}

/** Git lists a folder with nothing but ignored files in it as well as those files. */
const outermost = (paths: string[]) => paths.filter((path) => !paths.some((other) => other !== path && path.startsWith(other)));

/** The old version is still set aside, so nothing there may be deleted. */
class StrandedError extends Error {}

/** Puts what the build made in place, then runs `commit`, which goes last: until HEAD moves, the update stays on offer. */
async function swapIn(stage: string, aside: string, made: string[], commit: () => Promise<unknown>): Promise<void> {
	const undo: (() => Promise<void>)[] = [];
	const move = async (from: string, to: string) => {
		mkdirSync(dirname(to), { recursive: true });
		await rename(from, to);
		undo.unshift(() => rename(to, from));
	};
	try {
		for (const path of made) {
			const live = join(ROOT, path);
			if (existsSync(live)) await move(live, join(aside, path));
			await move(join(stage, path), live);
		}
		await commit();
	} catch (err) {
		for (const back of undo) {
			await back().catch((why: Error) => {
				throw new StrandedError(`the update failed (${(err as Error).message}) and the old version couldn't be put back (${why.message}). It is safe in ${aside}: close what uses ${ROOT}, then run npm ci there`);
			});
		}
		throw new Error(`the new version couldn't be put in place, so the old one is back: ${(err as Error).message}`);
	}
}

/** Windows refuses to move a folder while a virus scanner or another program has a file in it open. */
async function rename(from: string, to: string): Promise<void> {
	for (let tries = 1; ; tries++) {
		try {
			return renameSync(from, to);
		} catch (err) {
			if (tries === RENAME_TRIES || !["EPERM", "EBUSY", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
			await sleep(100);
		}
	}
}

/** What can't be deleted yet, the next update deletes. */
async function discard(staging: string): Promise<void> {
	await rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch((err: Error) => log(`left ${staging} behind: ${err.message}`));
	await git("worktree", "prune").catch(() => undefined);
}
