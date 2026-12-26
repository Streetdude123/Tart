import { snippetsIn } from "../luau-files.js";
import { SentBlocks } from "./sent-blocks.js";

/** One call of a chat's, in the order they were made. */
export interface Step {
	tool: string;
	args: Record<string, unknown>;
	startedAt: number;
	/** Absent when it failed. */
	endedAt?: number;
	/** The windows that were open, for a call that `listsWindows`. */
	windows?: readonly string[];
}

interface Tip {
	/** The tool it sends the agent to. */
	tool: string;
	says: string;
	/** A tip that doesn't fit costs more than one that is missed, so each of these leaves out whatever could mean something else. */
	fits: (steps: readonly Step[], timesSent: number) => boolean;
}

const LOAD_WAIT_MS = { least: 1_000, most: 10_000 };

const LUAU_TEXT = /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g;

/** The Luau that a call ran, or nothing if none of it says `word`. Its strings and comments are left out: they may hold any code. */
function ran({ tool, args }: Step, word: string): string {
	const said = tool === "define" ? [] : snippetsIn(args).filter((snippet) => snippet.includes(word));
	return said.map((snippet) => snippet.replace(LUAU_TEXT, (text) => (text.startsWith("--") ? " " : '""'))).join("\n");
}

const inEdit = ({ tool, args }: Step) => tool === "run_luau" && (args.context === undefined || args.context === "plugin");
const startsTest = ({ tool, args }: Step) => tool === "run_timeline" || (tool === "playtest" && (args.action === "start" || args.action === "run"));
const writesSource = (step: Step) => inEdit(step) && /\.Source\s*=(?!=)/.test(ran(step, ".Source"));

const LISTS_ALL = /\bgame\s*:\s*GetDescendants\s*\(/;

const TIMED_WAIT = (() => {
	const late = String.raw`os\.clock\(\)\s*-\s*\w+\s*>=?\s*[\d.]+`;
	const condition = String.raw`(?:(?!\b(?:return|local|end|repeat|until|task|os)\b)[^;\n]){1,300}?`;
	return new RegExp(String.raw`^repeat\s+task\.wait\([\d.]*\)\s+until\s+(?:${late}\s+or\b|${condition}\bor\s+${late})`);
})();
const HARMLESS_CALL = /\b(?:require|GetService|FindFirstChild|WaitForChild|GetPlayers|GetAttribute|clock)\s*\(/g;

/** Whether a snippet begins by waiting for something, with a limit. After any other statement, waitUntil would wait too early. */
function beginsWaiting(luau: string): boolean {
	const start = luau.search(/\brepeat\b/);
	if (start < 0 || !TIMED_WAIT.test(luau.slice(start))) return false;
	const [before, ...locals] = luau.slice(0, start).split(/\blocal\b/);
	return before!.trim() === "" && locals.every((one) => /^[^=]+=[^=]+$/.test(one) && !/\w\s*\(/.test(one.replace(HARMLESS_CALL, "")));
}

const EDITS_SOURCE = /\bSource\s*=(?!=)|\bUpdateSourceAsync\b|\btart\s*\.\s*Edit\b/;
/** Not of one character at a time, which is a scan, nor of a few to compare. */
const TAKES_CHARACTERS = /\.Source\s*:\s*sub\s*\((?!\s*1\s*,)(?!\s*([^,()]+?)\s*,\s*\1\s*\))(?![^()]*\)\s*[=~]=)/;
const TAKES_LINES = /\.Source\s*:\s*(?:split|gmatch)\s*\(/;
/** A loop over some of the lines, a table.concat of some, or a line number between two others. */
const BY_NUMBER = /\bfor\s+(\w+)\s*=(?!\s*1\s*,)[\s\S]{1,200}?\[\s*\1\b|\bconcat\s*\([^\n]*?"",(?!\s*1\s*,)[^",\n]+,[^",\n]+\)|\bfor\s+(\w+)\s*,[\s\S]{1,300}?\b\2\s*>=?\s*\d+\s+and\s+\2\s*<=?\s*\d/;

/**
 * Whether a snippet takes a part out of a script's Source, and does no more than read it. What starts at 1 is mostly a
 * limit on how much each script of many may say, and those have no lines to ask for yet.
 */
function cutsSource(luau: string): boolean {
	if (EDITS_SOURCE.test(luau)) return false;
	const held = new Set([...luau.matchAll(/\b(\w+)\s*=\s*[\w.:()"[\]]*\.Source\b(?!\s*[.:])/g)].map(([, name]) => name));
	const calls = luau
		.replace(/\bstring\s*\.\s*(sub|split|gmatch)\s*\(\s*([^,]+?)\s*,/g, "$2:$1(")
		.replace(/\b\w+(?=\s*:\s*(?:sub|split|gmatch)\b)/g, (name) => (held.has(name) ? ".Source" : name));
	return TAKES_CHARACTERS.test(calls) || (TAKES_LINES.test(calls) && BY_NUMBER.test(calls));
}

export const listsWindows = (tool: string): boolean => tool === "tart_places" || tool === "tart_status";

const KEEP: Tip = {
	tool: "define",
	says: "a block of this Luau has now come in three snippets. tart.define({name, source}) keeps it as tart.lib.<name>, and later calls need only that.",
	fits: (_, timesSent) => timesSent >= 3,
};

const TIPS: readonly Tip[] = [
	KEEP,
	{
		tool: "get_logs",
		says: 'tart.get_logs({context: "server"}) reads that output, with `match`, `severity` and `sinceSeconds` to narrow it, and playtest\'s run takes `logs: true`. LogService isn\'t needed.',
		fits: (steps) => steps.some((step) => /:\s*GetLogHistory\s*\(/.test(ran(step, "GetLogHistory")) || /\.MessageOut\s*:\s*(?:Connect|Once|Wait)\b/.test(ran(step, "MessageOut"))),
	},
	{
		tool: "playtest",
		says: "playtest's `scripts: [{script, edits: [{old, new}]}]` changes a script for one test only, so there is nothing to put back.",
		// Without the second write it may be an edit to keep.
		fits: (steps) => {
			const first = steps.findIndex(writesSource);
			const test = first < 0 ? -1 : steps.findIndex((step, at) => at > first && startsTest(step));
			return test > 0 && steps.slice(test).some(writesSource);
		},
	},
	{
		tool: "run_luau",
		says: 'in Luau, `for _, it in Find() do` goes through the place only, and Find("Part") through its parts. game:GetDescendants() is mostly Studio\'s own UI, plugins and styles.',
		fits: (steps) => steps.some((step) => step.tool === "run_luau" && LISTS_ALL.test(ran(step, "GetDescendants"))),
	},
	{
		tool: "search_scripts",
		says: 'tart.search_scripts({scripts: ["ServerScriptService.Combat:120-180"]}) reads those lines of a script, numbered, and {query} the lines that match, so no Source needs to be cut by hand.',
		fits: (steps) => steps.some((step) => step.tool === "run_luau" && cutsSource(ran(step, ".Source"))),
	},
	{
		tool: "open",
		says: 'tart.open("build/test.rbxl") opens a place file and returns its window once it is connected, so there is nothing to poll.',
		fits: (steps) =>
			steps.some((step, at) => {
				const last = steps[at - 1];
				const before = last?.tool === step.tool ? last.windows : undefined;
				return before !== undefined && (step.windows?.some((window) => !before.includes(window)) ?? false);
			}),
	},
	{
		tool: "playtest",
		says: 'playtest\'s start had already waited until the game could be played. If yours needs longer, let .tart/ready.client.luau say when, and start waits for that: tart.help("ready").',
		fits: (steps) =>
			steps.some(({ tool, args, endedAt }, at) => {
				const next = steps[at + 1];
				if (tool !== "playtest" || args.action !== "start" || args.ready === false || endedAt === undefined || !next) return false;
				const waited = next.startedAt - endedAt;
				return waited >= LOAD_WAIT_MS.least && waited <= LOAD_WAIT_MS.most;
			}),
	},
	{
		tool: "run_luau",
		says: "run_luau's `waitUntil` holds the code until its Luau returns true, and says so if that never comes, where a loop with a limit just goes on.",
		fits: (steps) => steps.some((step) => step.tool === "run_luau" && step.args.waitUntil === undefined && beginsWaiting(ran(step, "repeat"))),
	},
];

/** Names the built-in to an agent whose calls worked but went around it. One of these serves one chat: it says each tip once. */
export class Tips {
	private readonly left: Set<Tip>;
	private readonly blocks = new SentBlocks();
	private askedSetup = false;

	/** `setup` says what the chat's game still lacks. It comes before any other. */
	constructor(disabled: ReadonlySet<string>, private readonly setup: () => string | undefined = () => undefined) {
		this.left = new Set(TIPS.filter(({ tool }) => !disabled.has(tool)));
	}

	/** How many snippets of this chat had a block of Luau that `sent` has too. For calls that failed as well: they were sent. */
	note(steps: readonly Step[], sent: readonly string[]): number {
		if (!this.left.has(KEEP)) return 0;
		const ranAll = steps.flatMap(({ args }) => snippetsIn(args));
		for (const { tool, args, endedAt } of steps) {
			if (tool !== "define" || endedAt === undefined) continue;
			for (const source of [args.source, ...Object.values(args.libs ?? {})]) if (typeof source === "string") this.blocks.leaveOut(source);
		}
		// What none of them ran may be the text of a script, which is no helper of the chat's.
		const own = sent.filter((luau) => ranAll.some((snippet) => snippet.includes(luau))).join("\n");
		return this.blocks.add(/\[=*\[|`/.test(own) ? own.replace(LUAU_TEXT, (text) => (text.includes("\n") ? "" : text)) : own);
	}

	/** At most one line, so the others wait until they fit again. `sent` is the Luau that the agent wrote for these calls. */
	next(steps: readonly Step[], sent: readonly string[] = []): string | undefined {
		const timesSent = this.note(steps, sent);
		if (!this.askedSetup) {
			this.askedSetup = true;
			const says = this.setup();
			if (says) return `tip: ${says}`;
		}
		for (const tip of this.left) {
			if (!tip.fits(steps, timesSent)) continue;
			this.left.delete(tip);
			return `tip: ${tip.says}`;
		}
		return undefined;
	}
}
