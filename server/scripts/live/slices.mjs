// The part of some JavaScript files that a check used, cut out so that it can be found again, or not, in a later version.
// It leans on how the files are laid out, as tsc and this repo do: what is inside a block is indented further than its ends.

const CLOSES = /^[)\]}`]/;
const DECLARES = /^(?:export )?(?:default )?(?:async )?(?:const|let|var|class|function\*?) (?:([{[].*?[}\]]) =|([\w$]+))/;
const ADDS_TO = /^([\w$]+)\.push\(/;
const IMPORTS = /^import (.*?) from /;
const WORD = /[A-Za-z_$][\w$]*/g;

const indentOf = (line) => /^\s*/.exec(line)[0].length;

/** Its lines without comments and empty ones, which offset is on which of them, and its top-level statements. */
export function parse(text) {
	const [lines, starts, at] = [[], [0], []];
	const units = [];
	let [inTemplate, inComment] = [false, false];
	for (const raw of text.split("\n")) {
		starts.push(starts.at(-1) + raw.length + 1);
		const line = raw.trimEnd();
		const bare = line.trimStart();
		const wasInTemplate = inTemplate;
		if (!inTemplate) {
			const opens = !inComment && bare.startsWith("/*");
			const isComment = inComment || opens || bare.startsWith("//") || bare === "";
			if (inComment || opens) inComment = !bare.includes("*/");
			if (isComment) {
				at.push(undefined);
				continue;
			}
		}
		if ((line.replace(/\\./g, "").match(/`/g)?.length ?? 0) % 2) inTemplate = !inTemplate;
		if (!wasInTemplate && indentOf(line) === 0 && !CLOSES.test(line)) units.push({ from: lines.length });
		at.push(lines.length);
		lines.push(line);
	}
	for (const [index, unit] of units.entries()) {
		unit.to = (units[index + 1]?.from ?? lines.length) - 1;
		const head = lines.slice(unit.from, unit.to + 1).join(" ");
		const [, many, one] = DECLARES.exec(head) ?? [];
		const names = one ?? many ?? IMPORTS.exec(head)?.[1] ?? ADDS_TO.exec(head)?.[1];
		// One that declares nothing is there for what it does.
		unit.names = names?.match(WORD);
		unit.isClass = /^(export )?(default )?class /.test(head);
	}
	const lineAt = (offset) => {
		let [low, high] = [0, starts.length - 1];
		while (high - low > 1) {
			const middle = (low + high) >> 1;
			if (starts[middle] <= offset) low = middle;
			else high = middle;
		}
		return at[low];
	};
	return { lines, units, lineAt };
}

/** Whether everything between these two lines is inside the block they open and close. */
function isBlock(lines, from, to) {
	const indent = indentOf(lines[from]);
	if (to - from < 2 || indentOf(lines[to]) !== indent) return false;
	for (let index = from + 1; index < to; index += 1) if (indentOf(lines[index]) <= indent) return false;
	return true;
}

/** [from, to] without the inside of each function in it, as [[from, to], ...]. */
function without(lines, from, to, functions) {
	const kept = [];
	let start = from;
	const inside = functions.filter((each) => each.from >= from && each.to <= to && !(each.from === from && each.to === to) && isBlock(lines, each.from, each.to));
	for (const { from: head, to: tail } of inside.sort((a, b) => a.from - b.from || b.to - a.to)) {
		if (head < start) continue;
		kept.push([start, head]);
		start = tail;
	}
	kept.push([start, to]);
	return kept;
}

const NOTHING = [];

/** How often lines cut out as `spans` of `old` stand in `lines`, whatever is inside the blocks left out. */
function count(old, spans, lines) {
	const [first] = spans[0];
	let found = 0;
	for (let start = lines.indexOf(old[first]); start >= 0; start = lines.indexOf(old[first], start + 1)) {
		let at = start;
		const fits = spans.every(([from, to], index) => {
			if (index > 0) {
				const indent = indentOf(old[from]);
				while (at < lines.length && indentOf(lines[at]) > indent) at += 1;
			}
			for (let line = from; line <= to; line += 1, at += 1) if (lines[at] !== old[line]) return false;
			return true;
		});
		if (fits) found += 1;
	}
	return found;
}

export const isThere = (old, spans, now) => count(old.lines, spans, now.lines) === count(old.lines, spans, old.lines);

/** Statements that name nothing run whenever the file is loaded. */
export const effects = ({ lines, units }) => units.filter(({ names }) => !names).map(({ from, to }) => lines.slice(from, to + 1).join("\n")).join("\n");

/** What code can mean by a name: not the member of something, nor what is surely only a string. */
const namesIn = (text) => text.replace(/"[\w .:-]*"/g, "").replace(/(?<!\.\.)\.\s*#?[A-Za-z_$][\w$]*/g, "").match(WORD) ?? NOTHING;

/**
 * What ran, and the top-level statements whose names it uses, those that these use, and so on. `files` holds what parse gave,
 * `functions` each one's known functions as { from, to, ran }, and `more` further spans to start from.
 * Gives { file: spans of each piece }.
 */
export function slice(files, functions, more = new Map()) {
	const pieces = new Map([...files.keys()].map((file) => [file, new Map()]));
	const declared = new Map();
	for (const [file, { units }] of files) {
		for (const unit of units) for (const name of unit.names ?? NOTHING) declared.set(name, [...(declared.get(name) ?? NOTHING), [file, unit]]);
	}
	const seen = new Set();
	const add = (file, from, to) => {
		const { lines } = files.get(file);
		const key = `${from}-${to}`;
		if (pieces.get(file).has(key)) return;
		const spans = without(lines, from, to, functions.get(file) ?? NOTHING);
		pieces.get(file).set(key, spans);
		for (const [start, end] of spans) {
			for (const name of namesIn(lines.slice(start, end + 1).join("\n"))) {
				if (seen.has(name)) continue;
				seen.add(name);
				for (const [where, unit] of declared.get(name) ?? NOTHING) add(where, unit.from, unit.to);
			}
		}
	};
	for (const [file, known] of functions) {
		for (const { from, to, ran } of known) {
			if (!ran) continue;
			add(file, from, to);
			const home = files.get(file).units.find((unit) => unit.isClass && unit.from <= from && unit.to >= to);
			if (home) add(file, home.from, home.to);
		}
	}
	for (const [file, spans] of more) for (const [from, to] of spans) add(file, from, to);
	return new Map([...pieces].map(([file, found]) => [file, [...found.values()]]).filter(([, found]) => found.length > 0));
}

/** Where a check called `name` is written down: its own entry in a list, or the statement that is all about it. */
export function entryOf({ lines }, name) {
	const quoted = [`"${name}"`, `'${name}'`];
	const at = lines.findIndex((line) => quoted.some((each) => line.includes(`name: ${each}`) || new RegExp(`^\\s*[\\w.]+\\(${each}`).test(line)));
	if (at < 0) return undefined;
	let from = at;
	if (lines[at].trimStart().startsWith("name:")) while (from > 0 && indentOf(lines[from]) >= indentOf(lines[at])) from -= 1;
	let to = from + 1;
	while (to < lines.length && indentOf(lines[to]) > indentOf(lines[from])) to += 1;
	// Written on one line, it has no end of its own.
	return [from, CLOSES.test(lines[to]?.trimStart() ?? "") ? to : from];
}
