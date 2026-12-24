// live/crash-questions.mjs against a Studio that fails it: no test may be left running, and each question gets its line.
import { it } from "node:test";
import assert from "node:assert/strict";
import { askAll, parts } from "./live/crash-questions.mjs";

const names = parts.flatMap(({ questions }) => questions.map(({ name }) => name));
const quick = parts.map((part) => ({ ...part, hand: undefined, args: part.args ?? (part.hand ? {} : undefined), questions: part.questions.map(({ name }) => ({ name, ask: async () => { throw new Error("no answer"); } })) }));

function fakeStudio(isClean) {
	const studio = { running: 0, cleaned: 0, async start() { studio.running = 1; }, async probe() { return true; }, async cleanUp() {
		studio.cleaned += 1;
		if (isClean) studio.running = 0;
		return { clean: isClean, detail: "1 playtest links" };
	} };
	return studio;
}

it("every question gets a line and every test an end, even when all of them fail", async () => {
	const studio = fakeStudio(true);
	const lines = [];
	assert.equal(await askAll(studio, (line) => lines.push(line), quick), true);
	assert.deepEqual(lines.map((line) => line.slice(0, 20).trim()), names);
	assert.ok(lines.every((line) => /UNKNOWN: ask again/.test(line)));
	assert.deepEqual([studio.running, studio.cleaned], [0, parts.length]);
});

it("a test that can't be ended stops the questions and says so", async () => {
	const studio = fakeStudio(false);
	const lines = [];
	assert.equal(await askAll(studio, (line) => lines.push(line), quick), false);
	assert.match(lines.at(-1), /^STOPPED: .* by hand/);
	assert.equal(studio.cleaned, 1);
});
