import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ToolService } from "../mcp.js";
import { pluginTools } from "./plugin-tools.js";
import { codeModeService } from "./service.js";
import { inWindows } from "./stand-in.js";
import { Tips, type Step } from "./tips.js";

/** Calls that take no time, 10 ms apart, but for what each says itself. */
const steps = (...given: Partial<Step>[]): Step[] => given.map((step, at) => ({ tool: "run_luau", args: {}, startedAt: at * 10, endedAt: at * 10, ...step }));
const runs = (code: string, args: Record<string, unknown> = {}): Partial<Step> => ({ args: { code, ...args } });
const plays = (args: Record<string, unknown> = {}): Partial<Step> => ({ tool: "playtest", args: { action: "start", ...args } });
const places = (...windows: string[]): Partial<Step> => ({ tool: "tart_places", windows });
const status = (...names: string[]): Partial<Step> => ({ tool: "tart_status", windows: names });

const tipFor = (...given: Partial<Step>[]) => new Tips(new Set()).next(steps(...given));

describe("a tip names the built-in for", () => {
	const LOGS = "for _, m in game:GetService('LogService'):GetLogHistory() do print(m.message) end";
	const SWAP = 'local s = game.A shared.keep = s.Source s.Source = s.Source:gsub("a", "b")';
	const WAIT = "local r = require(game.A).own local t = os.clock() repeat task.wait() until ";

	it("reading the log by hand, wherever a tool runs Luau", () => {
		for (const step of [
			runs(LOGS),
			plays({ action: "run", server: LOGS }),
			{ tool: "run_timeline", args: { events: [{ at: 0, code: "game.LogService.MessageOut:Connect(print)" }] } },
		]) {
			assert.match(tipFor(step) ?? "", /^tip: .*tart\.get_logs/);
		}
	});

	it("nothing in code that is only passed on", () => {
		for (const step of [
			runs(`-- ${LOGS}`),
			runs(`--[==[ ${LOGS} ]==] return 1`),
			runs(`script.Source = [[${LOGS}]]`),
			runs('return tart.Grep(game.A, "x:GetLogHistory(")'),
			runs("return 'it\\'s x:GetLogHistory()'"),
			{ tool: "define", args: { name: "Log", source: LOGS } },
			plays({ scripts: [{ script: "A", source: LOGS }] }),
		]) {
			assert.equal(tipFor(step), undefined);
		}
	});

	it("a script changed for a test and put back, and not one changed for good", () => {
		assert.match(tipFor(runs(SWAP), plays(), plays({ action: "stop" }), runs("game.A.Source = shared.keep")) ?? "", /`scripts: /);
		assert.equal(tipFor(runs(SWAP), plays()), undefined);
		assert.equal(tipFor(runs(SWAP), runs(SWAP), plays()), undefined);
		assert.equal(tipFor(runs("return game.A.Source == 1"), plays(), runs("return game.A.Source == 1")), undefined);
	});

	it("going over all of game, Studio's own instances included, and not over one service", () => {
		const loop = (root: string) => runs(`local out = {} for _, d in ${root}:GetDescendants() do table.insert(out, d.Name) end return out`);
		assert.match(tipFor(loop("game")) ?? "", /tart\.Find\("Part"\)/);
		assert.equal(tipFor(loop("workspace")), undefined);
		assert.equal(tipFor(loop("game.ServerStorage")), undefined);
	});

	it("polling until a window is there, and not until one is gone", () => {
		assert.match(tipFor(places("A"), places("A"), places("A", "B")) ?? "", /tart\.open/);
		assert.match(tipFor(status(), status("B")) ?? "", /tart\.open/);
		assert.equal(tipFor(places("A", "B"), places("A")), undefined);
		assert.equal(tipFor(status("A"), status("A")), undefined);
		assert.equal(tipFor(places(), status("A")), undefined);
		assert.equal(tipFor(places("A"), runs("return 1"), places("A", "B")), undefined);
	});

	it("sleeping right after a start, and not for watching a game or for a start that skipped its wait", () => {
		const after = (ms: number, args = {}) => tipFor(plays(args), { startedAt: ms });
		assert.match(after(4_000) ?? "", /\.tart\/ready/);
		assert.equal(after(200), undefined);
		assert.equal(after(30_000), undefined);
		assert.equal(after(4_000, { ready: false }), undefined);
		assert.equal(tipFor({ ...plays(), endedAt: undefined }, { startedAt: 4_000 }), undefined);
	});

	it("code that begins by waiting with a limit, and not a wait that comes after something else", () => {
		assert.match(tipFor(runs(`${WAIT}r.on or os.clock()-t>8 return 1`)) ?? "", /`waitUntil`/);
		assert.match(tipFor(runs(`${WAIT}os.clock() - t > 8 or r.on return 1`)) ?? "", /`waitUntil`/);
		for (const code of [
			`shared.stopAt = 1 ${WAIT}r.on or os.clock()-t>8`,
			`local fired = game.A:InvokeServer() ${WAIT}r.on or os.clock()-t>8`,
			`${WAIT}os.clock()-t>8 return r.on or r.off`,
			`${WAIT}r.on return r.a or os.clock()-t>8`,
		]) {
			assert.equal(tipFor(runs(code)), undefined);
		}
		assert.equal(tipFor(runs(`${WAIT}r.on or os.clock()-t>8`, { waitUntil: "return true" })), undefined);
	});

	it("cutting a part out of a script's Source, and not for an edit of it or a look at each line", () => {
		const LINES = 'local all = game.A.Source:split("\\n") local out = {} ';
		for (const code of [
			"local s = game.A.Source return s:sub(100, 900)",
			'return game:GetService("ServerScriptService").A.Source:sub(3001, 6000)',
			"return string.sub(game.A.Source, -3000, -1)",
			'local s = game.A.Source local at = s:find("x", 1, true) return s:sub(math.max(1, at - 200), at + 400)',
			`${LINES}for i = 120, 180 do out[#out + 1] = all[i] end return out`,
			'return table.concat(string.split(game.A.Source, "\\n"), "\\n", 120, 180)',
			'for i, line in game.A.Source:split("\\n") do if i >= 120 and i <= 180 then print(i, line) end end',
		]) {
			assert.match(tipFor(runs(code)) ?? "", /^tip: .*scripts: \["ServerScriptService\.Combat:120-180"\]/, code);
		}
		for (const code of [
			"local s = game.A.Source game.A.Source = s:sub(1, 90) .. s:sub(120)",
			'local s = game.A.Source game:GetService("ScriptEditorService"):UpdateSourceAsync(game.A, function() return s:sub(9) end)',
			"local s = game.A.Source tart.Edit(game.A, {{s:sub(100, 200), 'x'}})",
			"local out = {} for _, s in tart.Find('LuaSourceContainer') do out[s.Name] = s.Source:sub(1, 3000) end return out",
			'return #game.A.Source:split("\\n")',
			'for _, s in game:QueryDescendants("Script") do local n = #s.Source:split("\\n") if n >= 100 and n <= 500 then print(s, n) end end',
			`${LINES}for i = 1, #all do if all[i]:find("x") then out[#out + 1] = i end end return out`,
			"local s, dots = game.A.Source, 0 for i = 1, #s do if game.A.Source:sub(i, i) == '.' then dots += 1 end end return dots",
			'return game.A.Source:sub(1, 8) == "--!strict"',
			"local n = game.A.Name return n:sub(1, 3), #game.A.Source",
			"return [[ game.A.Source:sub(1, 9) ]]",
		]) {
			assert.equal(tipFor(runs(code)), undefined, code);
		}
	});

	it("each habit once, one to a reply, and never a tool the config hides", () => {
		const both = steps(runs(LOGS), places(), places("A"));
		const tips = new Tips(new Set());
		assert.match(tips.next(both) ?? "", /get_logs/);
		assert.match(tips.next(both) ?? "", /tart\.open/);
		assert.equal(tips.next(both), undefined);
		assert.equal(new Tips(new Set(["get_logs", "open"])).next(both), undefined);
		const unready = new Tips(new Set(), () => "set the game up");
		assert.equal(unready.next(both), "tip: set the game up");
		assert.match(unready.next(both) ?? "", /get_logs/);
	});
});

describe("a tip ends the reply", () => {
	const LOGS = "return game.LogService:GetLogHistory()";
	const serving = (reply: CallToolResult) => {
		const inner: ToolService = { list: () => [...pluginTools], call: async () => reply, onChanged: () => {}, offChanged: () => {} };
		return codeModeService(inWindows(inner), { hybrid: true });
	};
	const texts = ({ content }: CallToolResult) => content.map((block) => (block.type === "text" ? block.text : ""));

	it("of a script and of a direct call, once between them", async () => {
		const scripted = serving({ content: [{ type: "text", text: "ok" }] });
		assert.match(texts(await scripted.call("execute", { luau: LOGS }))[0]!, /ok[\s\S]*\n\ntip: tart\.get_logs[^\n]*$/);
		assert.deepEqual(texts(await scripted.call("run_luau", { code: LOGS })), ["ok"]);
		assert.match(texts(await serving({ content: [{ type: "text", text: "ok" }] }).call("run_luau", { code: LOGS }))[1]!, /^tip: /);
	});

	it("but not of one that failed, whose own hint matters more", async () => {
		const service = serving({ content: [{ type: "text", text: "error: x" }], isError: true });
		for (const failed of [await service.call("execute", { luau: LOGS }), await service.call("run_luau", { code: LOGS })]) assert.doesNotMatch(texts(failed).join(), /tip: /);
	});
});
