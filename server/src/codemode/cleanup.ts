/** Says what is wrong with a script, or nothing if it compiles. */
export type Check = (source: string) => string | undefined;

const FINALLY = /(?<![\p{ID_Continue}$])finally(?=((?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)*)\{)/gu;
const PROBE = "let __cleanup__;";
const ENTER = " __cleanup__(1); try {";
const LEAVE = "} finally { __cleanup__(-1); } }";
/** A script with more braces than this in its cleanup runs without marks. */
const MAX_CHECKS = 400;

/**
 * Has every `finally` block say when it is entered and left, through `__cleanup__`. A cancelled script may still run
 * its cleanup and nothing else, and from outside a call made in `finally` looks like any other. Adds no lines.
 *
 * Only a parser knows a block from the same characters in a string, a template or a regular expression, so the one that
 * will run the script is asked: a stray `#` breaks code and nothing else, and a name can be declared twice only by
 * declaring it twice in one block.
 */
export function markCleanup(source: string, check: Check): string {
	let marked = source;
	let checks = 0;
	// Last first, so what is marked never moves what is still to come.
	for (const { index, 0: word, 1: gap } of [...source.matchAll(FINALLY)].reverse()) {
		const start = index + word.length + gap!.length + 1;
		checks += 1;
		if (check(`${marked.slice(0, index)}#${marked.slice(index)}`) === undefined) continue;

		const [before, after] = [marked.slice(0, start), marked.slice(start)];
		let end = after.indexOf("}");
		const closes = () => /redefinition/.test(check(`${before}${PROBE}${after.slice(0, end)};${PROBE}${after.slice(end)}`) ?? "");
		while (end >= 0 && ++checks <= MAX_CHECKS && !closes()) end = after.indexOf("}", end + 1);
		if (end < 0 || checks > MAX_CHECKS) return source;
		marked = before + ENTER + after.slice(0, end) + LEAVE + after.slice(end + 1);
	}
	return marked;
}
