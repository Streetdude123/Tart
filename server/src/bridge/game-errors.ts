import type { ToolResult } from "../protocol.js";
import type { Playtest } from "./playtest.js";
import { textOf } from "../results.js";
import { sideOf, type Session } from "./session.js";

/** One text a DataModel's scripts threw, how often, and where when the text itself doesn't say. */
interface Thrown {
	text: string;
	at?: string;
	count: number;
	/** The variables where it happened. */
	locals?: string;
}

interface Report {
	total: number;
	list: Thrown[];
}

const LABEL = "game errors: ";
const HINT = "playtest's variables: true shows its variables";
const MAX_SHOWN_CHARS = 240;
const MAX_LOCALS_CHARS = 160;
/** What Log/Errors.luau puts between the lines of one error. Replies indent them instead. */
const LINE_BREAK = " | ";
/** Replies an agent judges a playtest by. */
const SUMS_UP = new Set(["playtest", "run_timeline"]);

/** The first line of each error in a reply, as run_luau, run_timeline and get_logs all write one. */
const errorsIn = (reply: string): string[] => [...reply.matchAll(/\[error\] (.+)/g)].map(([, text]) => text!);

const isShownIn = (lines: string[], { text }: Thrown): boolean => {
	const start = text.split(LINE_BREAK, 1)[0]!;
	return start !== "" && lines.some((line) => line.startsWith(start));
};

const isReport = (value: unknown): value is Report => typeof (value as Report)?.total === "number" && Array.isArray((value as Report).list);

/** What one playtest's scripts threw, as each of its DataModels last reported it. */
export class GameErrors {
	private readonly reports = new Map<string, Report>();
	/** Errors that replies have shown, some of them before their report got here. */
	private readonly shown = new Set<string>();
	/** The reports as a snippet's reply was last told of them, so the next one only hears of more. */
	private told = new Map<string, Report>();

	/** Each report counts from the start of the test, so a repeated or late one does no harm. */
	report(from: Session, sent: unknown): void {
		if (isReport(sent)) this.reports.set(sideOf(from), sent);
	}

	sawText(reply: string): void {
		for (const text of errorsIn(reply)) this.shown.add(text);
	}

	/** One line about the errors no reply has shown, or nothing when there are none. `reply` is the one it goes into. */
	line(reply: string): string | undefined {
		const { thrown, counts, total } = this.unseen(reply);
		if (total === 0) return undefined;
		const [first] = thrown;
		// A DataModel names a limited number of texts, so there can be more errors than it named.
		if (!first) return `${LABEL}${counts.join(", ")}, besides those shown`;
		const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
		return `${LABEL}${counts.join(", ")}${thrown.length > 1 ? "; first" : ""}: ${cut(first.text, MAX_SHOWN_CHARS)}${first.at ? ` (at ${first.at})` : ""}${first.locals ? `${LINE_BREAK}${cut(first.locals, MAX_LOCALS_CHARS)}` : ""}`;
	}

	/** The same, only when there are more than the last time this was asked. */
	news(reply: string): string | undefined {
		// What was read after it was told counts in neither.
		if (this.unseen(reply).total <= this.unseen(reply, this.told).total) return undefined;
		this.told = new Map(this.reports);
		return this.line(reply);
	}

	/** Whether `reply` itself shows one of them. */
	isIn(reply: string): boolean {
		const lines = errorsIn(reply);
		return lines.length > 0 && [...this.reports.values()].some(({ list }) => list.some((one) => isShownIn(lines, one)));
	}

	private unseen(reply: string, reports = this.reports): { thrown: Thrown[]; counts: string[]; total: number } {
		const shown = [...this.shown, ...errorsIn(reply)];
		const thrown: Thrown[] = [];
		const counts: string[] = [];
		let total = 0;
		for (const [where, report] of reports) {
			const seen = report.list.filter((one) => isShownIn(shown, one));
			const left = report.total - seen.reduce((sum, { count }) => sum + count, 0);
			if (left <= 0) continue;
			thrown.push(...report.list.filter((one) => !seen.includes(one)));
			counts.push(`${left} on ${where}`);
			total += left;
		}
		return { thrown, counts, total };
	}
}

/** Called before a tool runs. Gives what puts the game's errors into its reply, for the playtest it ran in, started or ended. */
export function errorsDuring(window: Session, target: Session = window): (tool: string, inGame: boolean, reply: ToolResult) => ToolResult {
	const { started, current } = window.tests;
	const running: Playtest | undefined = target.link?.test ?? (current?.live ? current : undefined);
	return (tool, inGame, reply) => {
		const test = window.tests.started === started ? running : window.tests.started;
		if (!test) return reply;
		const { errors } = test;
		const data = reply.structuredContent;
		const text = data ? [data.logs, data.value].flat().filter((line) => typeof line === "string").join("\n") : textOf(reply.content);
		// A script may drop the data it got, and then nobody saw them.
		if (!data) errors.sawText(text);
		const line = SUMS_UP.has(tool) ? errors.line(text) : inGame && tool === "run_luau" ? errors.news(text) : undefined;
		const hint = test.couldShowVariables && (line || errors.isIn(text)) ? HINT : undefined;
		if (!line && !hint) return reply;
		const said = [line, hint].filter((one) => one !== undefined);
		return {
			...reply,
			content: [...reply.content, ...said.map((text) => ({ type: "text" as const, text }))],
			...(data ? { structuredContent: { ...data, gameErrors: [line?.slice(LABEL.length), hint].filter(Boolean).join("; ") } } : {}),
		};
	};
}

export const isErrorLine = (text: string): boolean => text.startsWith(LABEL) || text === HINT;

export const hintIn = (content: readonly { type: string }[]): string | undefined => (content.some((block) => (block as { text?: string }).text === HINT) ? HINT : undefined);

/** A reply made of several others gives the hint once, at the last error it's about. */
export function hintOnce(reply: string): string {
	const last = reply.lastIndexOf(HINT);
	return last < 0 ? reply : reply.slice(0, last).replaceAll(new RegExp(`(\\n|\\\\n|; )*${HINT}`, "g"), "") + reply.slice(last);
}
