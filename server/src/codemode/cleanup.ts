/** Words a value can't end with, so a `/` after one starts a regular expression. */
const BEFORE_VALUE = new Set("await case delete do else in instanceof new of return throw typeof void yield".split(" "));

const SPACE = /(?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)+/y;
const WORD = /[\p{ID_Continue}$]+/uy;
const REGEX = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;

/** Where the string opened just before `at` ends: past its quote, or past the `${` that interrupts a template. */
function stringEnd(code: string, at: number, quote: string): { end: number; interrupted: boolean } {
	for (; at < code.length; at++) {
		if (code[at] === "\\") at++;
		else if (code[at] === quote) return { end: at + 1, interrupted: false };
		else if (quote === "`" && code[at] === "$" && code[at + 1] === "{") return { end: at + 2, interrupted: true };
	}
	return { end: at, interrupted: false };
}

/**
 * Has every `finally` block say when it is entered and left, through `__cleanup__`. A cancelled script may still run
 * its cleanup and nothing else, and from outside a call made in `finally` looks like any other. Adds no lines.
 */
export function markCleanup(code: string): string {
	if (!/\bfinally\b/.test(code)) return code;
	const open: ("block" | "finally" | "template")[] = [];
	let marked = "";
	let last = "";
	let at = 0;

	const match = (pattern: RegExp): string | undefined => {
		pattern.lastIndex = at;
		return pattern.exec(code)?.[0];
	};
	const take = (text: string, instead = text) => {
		marked += instead;
		at += text.length;
	};
	const takeString = (from: number, quote: string) => {
		const { end, interrupted } = stringEnd(code, from, quote);
		take(code.slice(at, end));
		if (interrupted) open.push("template");
		last = interrupted ? "{" : quote;
	};

	while (at < code.length) {
		const space = match(SPACE);
		if (space) {
			take(space);
			continue;
		}
		const word = match(WORD);
		if (word) {
			take(word);
			last = last === "." ? "property" : word;
			continue;
		}

		const char = code[at]!;
		const regex = char === "/" && (BEFORE_VALUE.has(last) || !/[\p{ID_Continue}$)\]}"'`]$/u.test(last)) ? match(REGEX) : undefined;
		if (regex) {
			take(regex);
			last = ")";
		} else if (char === '"' || char === "'" || char === "`") {
			takeString(at + 1, char);
		} else if (char === "{") {
			const cleanup = last === "finally";
			open.push(cleanup ? "finally" : "block");
			take(char, cleanup ? "{ __cleanup__(1); try {" : char);
			last = char;
		} else if (char === "}") {
			const closed = open.pop();
			if (closed === "template") {
				takeString(at + 1, "`");
				continue;
			}
			take(char, closed === "finally" ? "} finally { __cleanup__(-1); } }" : char);
			last = char;
		} else {
			take(char);
			last = char;
		}
	}
	return marked;
}
