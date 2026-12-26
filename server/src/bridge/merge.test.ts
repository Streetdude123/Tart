import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeChange } from "./merge.js";

const merged = (was: unknown, mine: unknown, theirs: unknown) => {
	const { value, clashes } = mergeChange(was, mine, theirs, "ctx.t");
	return [value, clashes.map(({ path, kept, lost }) => `${path} ${kept}/${lost}`).join(", ")];
};

test("what two sides change in one table at once is all there, and one that has to win is named", () => {
	assert.deepEqual(merged(["a"], ["a", "mine"], ["a", "theirs"]), [["a", "theirs", "mine"], ""]);
	assert.deepEqual(merged(["a"], ["a", "mine"], []), [["mine"], ""], "they took one out");
	assert.deepEqual(merged(["a", "b"], ["b"], ["a", "b", "theirs"]), [["b", "theirs"], ""], "I took one out");
	assert.deepEqual(merged([], { mine: 1 }, { theirs: [2] }), [{ mine: 1, theirs: [2] }, ""], "an empty table is no list yet");
	assert.deepEqual(merged({ gone: 1, log: [1] }, { log: [1, 2] }, { gone: 1, log: [1, 3] }), [{ log: [1, 3, 2] }, ""]);
	assert.deepEqual(merged({ phase: "a", done: false }, { phase: "b", done: true }, { phase: "c", done: true }), [{ phase: "b", done: true }, 'ctx.t.phase "b"/"c"']);
	assert.deepEqual(merged({ hits: 1 }, { hits: 2 }, { hits: 2 }), [{ hits: 2 }, "ctx.t.hits 2/2"], "two counted one each");
	assert.deepEqual(merged(["a"], ["x"], ["y"]), [["x"], 'ctx.t ["x"]/["y"]']);
});
