import assert from "node:assert/strict";
import { it } from "node:test";
import type { ToolResult } from "../protocol.js";
import { GameErrors, errorsDuring } from "./game-errors.js";
import type { Session } from "./session.js";

const server = { role: "server" } as Session;
const boom = { text: "ServerScriptService.Shop:12: boom", count: 2 };
const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] });

function windowWith(live = true) {
	const errors = new GameErrors();
	return { errors, window: { test: { live, errors } } as unknown as Session };
}

it("a snippet's data says there are new game errors, once, and stopping still says it", () => {
	const { errors, window } = windowWith();
	const data = (): ToolResult => ({ ...text("{}"), structuredContent: { ok: true, value: 1, logs: [] } });
	const run = (reply: ToolResult) => errorsDuring(window)("run_luau", true, reply);
	const clean = data();
	assert.equal(run(clean), clean);
	errors.report(server, { total: 2, list: [boom] });
	assert.equal(run(data()).structuredContent?.gameErrors, "2 on the server: ServerScriptService.Shop:12: boom");
	assert.equal(run(data()).structuredContent?.gameErrors, undefined);
	assert.equal(errorsDuring(window)("playtest", false, text("stopped")).content.length, 2);
});

it("an error that a reply shows isn't counted again, and one that is only like it is", () => {
	const { errors, window } = windowWith();
	errors.report(server, { total: 5, list: [boom, { text: "A:1: first | second", count: 1 }, { text: "A:2: x", count: 2, locals: "locals: hp = 7" }] });
	errorsDuring(window)("run_luau", true, text(`returned: nil\n\noutput during the run:\n  [error] ${boom.text}\n  [error] A:1: first\n    second\n  [print] A:2: x`));
	assert.equal(errorsDuring(window)("playtest", false, text("stopped")).content[1]?.type, "text");
	assert.equal(errors.line(""), "game errors: 2 on the server: A:2: x | locals: hp = 7");
});

it("a test that was over before the call isn't spoken of", () => {
	const { errors, window } = windowWith(false);
	errors.report(server, { total: 2, list: [boom] });
	assert.equal(errorsDuring(window)("playtest", false, text("No playtest")).content.length, 1);
});
