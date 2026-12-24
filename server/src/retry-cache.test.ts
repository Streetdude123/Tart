import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "./config.js";
import type { ToolResult } from "./protocol.js";
import { RetryCache } from "./retry-cache.js";

const reply = (chars: number): ToolResult => ({ content: [{ type: "text", text: "x".repeat(chars) }] });

test("a retry gets its first answer until newer ones need the room, in number or in size", () => {
	const third = Math.floor(config.maxMessageBytes / 3);
	const large = new RetryCache();
	for (const key of ["a", "b", "b", "c"]) large.set(key, reply(third));
	assert.deepEqual(["a", "b", "c"].map((key) => large.get(key) !== undefined), [false, true, true]);
	large.set("d", reply(10));
	assert.ok(large.get("b"));

	const many = new RetryCache();
	for (let index = 0; index <= 200; index++) many.set(String(index), reply(1));
	assert.deepEqual(["0", "1", "200"].map((key) => many.get(key) !== undefined), [false, true, true]);
});
