import { readyFile, type ReadyChecks } from "../luau-files.js";
import type { ToolResult } from "../protocol.js";
import { textOf } from "../results.js";
import type { Playtest } from "./playtest.js";
import { sideOf, type Session } from "./session.js";

/** Some games never stop adding instances, and those are playable too. */
const SETTLE_MS = 10_000;
const CHECK_SECONDS = 30;

type Side = "server" | "client";
type Ask = (peer: Session, tool: string, args: Record<string, unknown>) => Promise<ToolResult>;

/** How a playtest came to be playable. */
export interface Ready {
	/** Since all of it had connected. */
	seconds: number;
	/** The project's own files that said so. */
	by?: string[];
	/** What kept a side busy to the end, so nobody waited for it any longer. */
	unsettled?: string;
}

/** What became of a window's files before its playtest, when they aren't what it was opened with. */
export interface FilesNow {
	/** How many scripts and folders the window got, had changed or lost. */
	updated: number;
	/** What it hasn't got, by path. */
	not?: string[];
	/** Why nobody can tell. */
	unknown?: string;
}

const MOST_NAMED = 6;
export const changesInFiles = (count: number) => `${count} change${count === 1 ? "" : "s"} in the files`;

function filesNotes({ updated, not, unknown }: FilesNow): string[] {
	const notes = updated > 0 ? [`The window got ${changesInFiles(updated)} first.`] : [];
	if (unknown) notes.push(`This may be an OLD version of its files: ${unknown}.`);
	if (not) notes.push(`NOT as its files are now: ${not.slice(0, MOST_NAMED).join(", ")}${not.length > MOST_NAMED ? ` and ${not.length - MOST_NAMED} more` : ""}. tart.open(file) again gives a window that is, or says why it can't.`);
	return notes;
}

/** Until every one of `peers` has been quiet at the same time. Gives what kept it otherwise, which is no reason to fail. */
async function settle(peers: Session[], ask: Ask, endsAt: number): Promise<string | undefined> {
	const until = Math.min(Date.now() + SETTLE_MS, endsAt);
	for (;;) {
		const told = await Promise.all(peers.map(async (peer) => {
			const { structuredContent, isError, content } = await ask(peer, "peer", { action: "settle", seconds: Math.max(0, until - Date.now()) / 1000 });
			const { waited, why } = (structuredContent ?? {}) as { waited?: boolean; why?: string };
			const problem = isError ? textOf(content) : why;
			return { waited, problem, side: sideOf(peer) };
		}));
		const problems = [...new Set(told.flatMap(({ problem }) => problem || []))];
		if (problems.length > 0) return problems.map((problem) => `${problem} (${told.filter((each) => each.problem === problem).map(({ side }) => side).join(", ")})`).join("; ");
		// One may have become busy again while another was still building.
		if (!told.some(({ waited }) => waited)) return undefined;
	}
}

/**
 * Waits until a playtest whose DataModels have all connected can be played, and notes in `test.ready` how that went. The
 * project's own file decides for its side, and Playtest/Ready.luau in the plugin for a side without one. Returns why it
 * can't be played, which only a file can say.
 */
export async function whenReady(test: Playtest, checks: ReadyChecks, place: string, ask: Ask, endsAt = Infinity): Promise<string | undefined> {
	const began = Date.now();
	const spent = () => Math.round((Date.now() - began) / 100) / 10;
	if (checks.problem) return `${checks.problem} Fix it, or pass ready: false`;
	const sides: [Session, Side][] = [];
	if (test.server) sides.push([test.server, "server"]);
	for (const client of test.clients) sides.push([client, "client"]);

	const checked = async (peer: Session, side: Side): Promise<string | undefined> => {
		const reply = await ask(peer, "run_luau", { code: "return", waitUntil: checks[side], context: side, player: side === "client" ? peer.player : undefined, timeoutSeconds: Math.max(1, Math.min(CHECK_SECONDS, (endsAt - Date.now()) / 1000)), _quiet: true });
		if (!reply.isError) return undefined;
		return `${sideOf(peer)} isn't ready ${spent().toFixed(1)}s after connecting, by ${readyFile(side)}: ${textOf(reply.content).replace(/^error: /, "")}`;
	};
	const unchecked = sides.filter(([, side]) => checks[side] === undefined).map(([peer]) => peer);
	const [unsettled, ...answers] = await Promise.all([
		settle(unchecked, ask, endsAt),
		...sides.filter(([, side]) => checks[side] !== undefined).map(([peer, side]) => checked(peer, side)),
	]);
	if (!test.live) return test.ended;
	const problems = answers.filter((answer) => answer !== undefined);
	if (problems.length > 0) return `${problems.join("; ").replace(/\.$/, "")}. If "${place}" isn't the game this file is for, pass ready: false`;
	const by = (["server", "client"] as const).filter((side) => checks[side] !== undefined).map(readyFile);
	test.ready = { seconds: spent(), ...(by.length > 0 && { by }), ...(unsettled && { unsettled }) };
	return undefined;
}

/** A shorter wait is what every start takes, and nothing to tell an agent. */
const LONG_WAIT_SECONDS = 2;

export interface Launch {
	noVariables?: string;
	ready?: Ready;
	files?: FilesNow;
}

/** What a reply's data says of the playtest its call started, in words. */
export function launchNotes({ noVariables, ready, files }: Launch): string[] {
	const notes = files ? filesNotes(files) : [];
	if (noVariables) notes.push(`No variables: ${noVariables}.`);
	if (!ready) return notes;
	const after = `${ready.seconds.toFixed(1)}s after connecting`;
	if (ready.unsettled) notes.push(`Not quiet ${after}: ${ready.unsettled}. ready: false skips this wait.`);
	else if (ready.by || ready.seconds >= LONG_WAIT_SECONDS) notes.push(`Ready ${after}${ready.by ? `, by ${ready.by.join(" and ")}` : ""}.`);
	return notes;
}

/** The reply to `call` with how the playtest it started came up, whichever tool that was. */
export function withLaunch(started: Playtest | undefined, call: string, reply: ToolResult): ToolResult {
	if (started?.by !== call) return reply;
	const { ready, files } = started;
	const data: Record<string, unknown> | undefined = reply.structuredContent && { ...reply.structuredContent, ...(ready && { ready }), ...(files && { files }) };
	const notes = launchNotes({ noVariables: data?.noVariables as string | undefined, ready, files });
	return { ...reply, content: [...reply.content, ...notes.map((text) => ({ type: "text" as const, text }))], ...(data && { structuredContent: data }) };
}
