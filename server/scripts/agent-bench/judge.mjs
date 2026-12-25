// What every group of tasks judges with.

import { difference } from "./place.mjs";

export const right = { ok: true, why: "" };
export const wrong = (why) => ({ ok: false, why });

/** The last JSON object in the reply, whole. */
export function answerIn(text) {
	for (let to = text.lastIndexOf("}"); to >= 0; to = to === 0 ? -1 : text.lastIndexOf("}", to - 1)) {
		for (let from = text.indexOf("{"); from >= 0 && from < to; from = text.indexOf("{", from + 1)) {
			try {
				return JSON.parse(text.slice(from, to + 1));
			} catch {}
		}
	}
	return undefined;
}

export const leafOf = (name) => String(name ?? "").replace(/\(.*$/, "").split(/[./:]/).at(-1).trim();

/** Right when it equals what one of the game's own reports says. */
export function matchesReport({ answer, events }, event, expected, same = (given, wanted) => given === wanted) {
	const reports = events.filter((entry) => entry.event === event).map((entry) => expected(entry.fields)).filter(Boolean);
	if (reports.length === 0) return wrong(`the game never reported such a ${event}`);
	if (!answer) return wrong("no JSON in the reply");
	const fits = reports.some((report) => Object.entries(report).every(([name, value]) => same(answer[name], value)));
	return fits ? right : wrong(`said ${JSON.stringify(answer)}, the game said ${JSON.stringify(reports.slice(-5))}`);
}

/** Right when only `allowed` differs from the fresh place. New instances are counted elsewhere. */
export function nothingElse(before, after, allowed) {
	const extra = difference(before, after).changed.filter((path) => !allowed.some((pattern) => pattern.test(path)));
	return extra.length === 0 ? right : wrong(`also changed ${extra.slice(0, 5).join(", ")}`);
}

/** Right when the answer is this, and nothing in the place changed. */
export function isExactly({ answer, before, after }, wanted, read = (name, value) => value) {
	if (!answer) return wrong("no JSON in the reply");
	const off = Object.entries(wanted).find(([name, value]) => JSON.stringify(read(name, answer[name])) !== JSON.stringify(value));
	return off ? wrong(`said ${JSON.stringify(answer)}, and ${off[0]} is ${JSON.stringify(off[1])}`) : nothingElse(before, after, []);
}
