import assert from "node:assert/strict";
import { test } from "node:test";
import { StdinMessages } from "./stdin-messages.js";

const filler = "x".repeat(5_000);
const refusedId = (line: string, chunk = 700) => {
	const passed: string[] = [];
	const refused: unknown[] = [];
	const input = new StdinMessages(4_000, (id) => refused.push(id));
	input.on("data", (data: Buffer) => passed.push(String(data)));
	const bytes = Buffer.from(`{"id":1}\n${line}\n{"id":2}\n`);
	for (let at = 0; at < bytes.length; at += chunk) input.write(bytes.subarray(at, at + chunk));
	return new Promise<unknown>((resolve) => {
		input.end(() => {
			assert.deepEqual(passed, ['{"id":1}\n', '{"id":2}\n']);
			assert.equal(refused.length, 1);
			resolve(refused[0]);
		});
	});
};

test("a message that is too large is dropped alone, and its id is found at either edge but never taken from an argument", async () => {
	const params = { arguments: { id: 9, code: filler } };
	assert.equal(await refusedId(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params })), 7);
	assert.equal(await refusedId(JSON.stringify({ method: "tools/call", params, jsonrpc: "2.0", id: "a\"7" }), 9_000), 'a"7');
	assert.equal(await refusedId(JSON.stringify({ method: "tools/call", params: { code: filler, id: 9 } })), undefined);
	assert.equal(await refusedId(JSON.stringify({ params: { id: 9, code: filler }, id: 7, method: "tools/call" })), 7);
});
