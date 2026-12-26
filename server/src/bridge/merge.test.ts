import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedContext } from "./context.js";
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

test("a field fought over again and again is one note with a count, and notes past the most kept are counted", () => {
	const context = new SharedContext();
	context.set("t", {}, "server");
	context.change("t", {}, { at: 1 }, "client 1");
	context.change("t", {}, { at: 2 }, "server");
	context.change("t", {}, { at: 3 }, "client 1");
	for (let index = 0; index < 305; index++) context.note(`line ${index}`);
	const { notes, values } = context.snapshot();
	assert.deepEqual(values, { t: { at: 3 } });
	assert.deepEqual(notes.slice(-2), ["[server] client 1 changed ctx.t.at at the same time: 2 was kept, and client 1's 1 is lost (the first of 2 times)", "... and 5 more notes and lines, past the 300 a timeline keeps"]);
});
