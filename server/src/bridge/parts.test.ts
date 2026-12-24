import assert from "node:assert/strict";
import { test } from "node:test";
import { PartJoiner } from "./parts.js";

const frame = (text: string) => Buffer.from(text);

test("parts of several messages at once come back whole, and a whole message passes through", () => {
	const joiner = new PartJoiner(100);
	const whole = frame('{"id":1}');
	assert.equal(joiner.take(whole), whole);
	assert.equal(joiner.take(frame("part a 1 2 one ")), undefined);
	assert.equal(joiner.take(frame("part b 1 2 {")), undefined);
	assert.equal(joiner.take(frame("part a 2 2 é 2 3"))?.toString(), "one é 2 3");
	assert.equal(joiner.take(frame("part b 2 2 }"))?.toString(), "{}");
});

test("a message missing a part, or past the limit, is dropped and holds nothing back", () => {
	const joiner = new PartJoiner(10);
	assert.equal(joiner.take(frame("part a 1 3 x")), undefined);
	assert.equal(joiner.take(frame("part a 3 3 z")), undefined);
	assert.equal(joiner.take(frame("part a 2 3 y")), undefined);
	assert.equal(joiner.take(frame("part b 1 2 12345678")), undefined);
	assert.equal(joiner.take(frame("part b 2 2 12345678")), undefined);
	assert.equal(joiner.take(frame("part c 1 2 12345")), undefined);
	assert.equal(joiner.take(frame("part c 2 2 67890"))?.toString(), "1234567890");
});
