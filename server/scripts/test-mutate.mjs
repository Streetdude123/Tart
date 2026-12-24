// The breakages mutate.mjs makes. The run itself is on demand only.
import test from "node:test";
import assert from "node:assert/strict";
import { apply, luauBreakages, maskLuau, tsBreakages } from "./mutate/breakages.mjs";

const everyLine = { has: () => true };
const broken = (make, source) => make("x", source, everyLine).map((breakage) => apply(source, breakage));

test("a TypeScript line is broken in its code, never in a type, an import or a string", () => {
	assert.deepEqual(broken(tsBreakages, 'import x from "a === b";\ninterface A { b: true }\nconst text = "a < b";'), []);
	assert.deepEqual(broken(tsBreakages, "const ok = a <= b;"), ["const ok = a < b;"]);
	assert.deepEqual(broken(tsBreakages, "send(message);"), [";"]);
	assert.deepEqual(tsBreakages("x", "a();\nb();", new Set([2])).map(({ line }) => line), [2]);
});

test("a Luau line is broken in its code, never in a comment, a string, a type or a signature", () => {
	assert.equal(maskLuau('a = "x == y" -- not\nb = [[\n1]]'), `a = ${" ".repeat(8)} ${" ".repeat(6)}\nb = ${"  \n   "}`);
	assert.deepEqual(broken(luauBreakages, 'type A = {\n\tb: true,\n}\nlocal function f(a: number): boolean\n-- a == b\nlocal s = "a == b"'), []);
	assert.deepEqual(broken(luauBreakages, "local ok = a == b"), ["local ok = a ~= b"]);
	assert.deepEqual(broken(luauBreakages, "\tself:send(message)"), ["\t"]);
});
