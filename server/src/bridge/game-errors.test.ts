import assert from "node:assert/strict";
import { it } from "node:test";
import type { ToolResult } from "../protocol.js";
import { errorsDuring, hintOnce } from "./game-errors.js";
import { openSession } from "./stand-ins.testing.js";

const server = Object.assign(openSession("server"), { role: "server" as const });
const boom = { text: "ServerScriptService.Shop:12: boom", count: 2 };
const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] });

function windowWith(live = true, couldShowVariables = false) {
	const window = openSession("window");
	const test = window.tests.start();
	// Only Windows can show them.
	Object.defineProperty(test, "couldShowVariables", { value: couldShowVariables });
	if (!live) test.end("it was stopped");
	return { errors: test.errors, window };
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

it("a reply with an error whose variables could have been had says how, once, and one without says nothing", () => {
	const { errors, window } = windowWith(true, true);
	const hint = "playtest's variables: true shows its variables";
	const last = (tool: string, reply: ToolResult) => (errorsDuring(window)(tool, true, reply).content.at(-1) as { text: string }).text;
	assert.equal(last("run_luau", text("returned: 1")), "returned: 1");
	errors.report(server, { total: 1, list: [boom] });
	assert.equal(last("get_logs", text(`[error] ${boom.text}`)), hint);
	assert.equal(last("get_logs", text("[error] CoreGui.TART_Exec.chunk1:1: mine")), "[error] CoreGui.TART_Exec.chunk1:1: mine");
	const { structuredContent } = errorsDuring(window)("run_luau", true, { ...text("{}"), structuredContent: { ok: true, logs: [`  [error] ${boom.text}`] } });
	assert.equal(structuredContent?.gameErrors, hint);
	assert.equal(hintOnce(`a\n${hint}\nb\n${hint}`), `a\nb\n${hint}`);
});
