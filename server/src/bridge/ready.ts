import type { CallLimits } from "../limits.js";
import type { ReadyChecks } from "../luau-files.js";
import type { ToolResult } from "../protocol.js";
import type { Playtest } from "./playtest.js";
import type { Session } from "./session.js";

/** Some games never stop adding instances, and those are playable too. */
const SETTLE_MS = 10_000;
const CHECK_SECONDS = 30;

type Side = "server" | "client";
type Ask = (peer: Session, tool: string, args: Record<string, unknown>) => Promise<ToolResult>;

const nameOf = (peer: Session, side: Side): string => (side === "server" ? "the server" : `client ${peer.player}`);

/** Until every one of `peers` has been quiet at the same time. Gives what kept it otherwise, which is no reason to fail. */
async function settle(peers: Map<Session, Side>, ask: Ask, endsAt: number): Promise<string | undefined> {
	const until = Math.min(Date.now() + SETTLE_MS, endsAt);
	for (;;) {
		const told = await Promise.all([...peers].map(async ([peer, side]) => {
			const { structuredContent, isError, content } = await ask(peer, "peer", { action: "settle", seconds: Math.max(0, until - Date.now()) / 1000 });
			const { waited, why } = (structuredContent ?? {}) as { waited?: boolean; why?: string };
			const problem = isError ? textOf(content) : why;
			return { waited, problem: problem && `${nameOf(peer, side)}: ${problem}` };
		}));
		const problems = told.flatMap(({ problem }) => problem ?? []);
		if (problems.length > 0) return problems.join("; ");
		// One may have become busy again while another was still building.
		if (!told.some(({ waited }) => waited)) return undefined;
	}
}

const textOf = (content: ToolResult["content"]): string => content.map((block) => (block.type === "text" ? block.text : "")).join("\n");

/**
 * Waits until a playtest whose DataModels have all connected can be played. The project's own file decides for its side,
 * and Playtest/Ready.luau in the plugin for a side without one. Returns why it isn't ready, which only a file can say.
 */
export async function whenReady(test: Playtest, checks: ReadyChecks, place: string, ask: Ask, endsAt = Infinity): Promise<string | undefined> {
	const began = Date.now();
	const spent = () => `${((Date.now() - began) / 1000).toFixed(1)}s`;
	if (checks.problem) return `${checks.problem} Fix it, or pass ready: false`;
	const sides: [Session, Side][] = [];
	if (test.server) sides.push([test.server, "server"]);
	for (const client of test.clients) sides.push([client, "client"]);

	const checked = async (peer: Session, side: Side): Promise<string | undefined> => {
		const reply = await ask(peer, "run_luau", { code: "return", waitUntil: checks[side], context: side, player: side === "client" ? peer.player : undefined, timeoutSeconds: Math.max(1, Math.min(CHECK_SECONDS, (endsAt - Date.now()) / 1000)), _quiet: true });
		if (!reply.isError) return undefined;
		return `${nameOf(peer, side)} isn't ready ${spent()} after connecting, by ${readyFile(side)}: ${textOf(reply.content).replace(/^error: /, "")}`;
	};
	const unchecked = new Map(sides.filter(([, side]) => checks[side] === undefined));
	const [unsettled, ...answers] = await Promise.all([
		settle(unchecked, ask, endsAt),
		...sides.filter(([, side]) => checks[side] !== undefined).map(([peer, side]) => checked(peer, side)),
	]);
	if (!test.live) return test.ended;
	const problems = answers.filter((answer) => answer !== undefined);
	if (problems.length > 0) return `${problems.join("; ").replace(/\.$/, "")}. If "${place}" isn't the game this file is for, pass ready: false`;
	const files = (["server", "client"] as const).filter((side) => checks[side] !== undefined).map(readyFile);
	test.readyLine = unsettled
		? `${UNSETTLED} ${spent()} after connecting (${unsettled}). Went on anyway; ready: false skips this wait.`
		: `${READY} ${spent()} after connecting${files.length > 0 ? `, by ${files.join(" and ")}` : ""}.`;
	return undefined;
}

export const readyFile = (side: Side): string => `.tart/ready.${side}.luau`;

const READY = "Ready";
const UNSETTLED = "Still busy";

export const isReadyLine = (text: string): boolean => new RegExp(`^(${READY}|${UNSETTLED}) [\\d.]+s after connecting`).test(text);

/** Called before a tool runs. Puts into its reply how long the playtest it started took to be ready, whichever tool that is. */
export function readyDuring(window: Session): (reply: ToolResult) => ToolResult {
	const { started } = window.tests;
	return (reply) => {
		const line = window.tests.started === started ? undefined : window.tests.started?.readyLine;
		if (!line) return reply;
		const { structuredContent: data } = reply;
		return { ...reply, content: [...reply.content, { type: "text", text: line }], ...(data ? { structuredContent: { ...data, ready: line } } : {}) };
	};
}
