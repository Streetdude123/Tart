#!/usr/bin/env node
// The same jobs on Tart, the original it came from and Roblox's own Studio MCP server, each used the way its own text asks.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sandbox, startClient } from "../harness.mjs";
import { COMPARING, FIXTURE, FIXTURE_FILE, ORIGINAL, OUT, REPO, preparedBuild } from "./build.mjs";
import { Refused, firstLine, percentile, probe, serverEnv, sleep } from "./studio.mjs";

const SELF = fileURLToPath(import.meta.url);
const RESULTS = join(OUT, "compare.json");
const USAGE = `node server/scripts/live/compare.mjs [options]
  (none)          time the jobs; needs run.mjs --prepare, its plugins in Studio, ${FIXTURE}.rbxl open, and "Enable Studio as
                  MCP server" on in Studio's Assistant. Saves every sample in ${RESULTS}
  --upfront       only what each server puts in an agent's context before any work; needs no Studio
  --self-test     try the Roblox side against a made-up server; needs no Studio
  --rounds N      samples of each job (40)
  --playtests N   samples of the playtest job (20)
  --wait N        seconds to wait for the fixture to connect (60)
  --original DIR  the original's repo, for --upfront (${ORIGINAL})`;

const { values: options } = parseArgs({
	options: {
		upfront: { type: "boolean" },
		"self-test": { type: "boolean" },
		"fake-roblox": { type: "string" },
		rounds: { type: "string", default: "40" },
		playtests: { type: "string", default: "20" },
		wait: { type: "string", default: "60" },
		original: { type: "string", default: ORIGINAL },
		help: { type: "boolean" },
	},
});

const say = (line) => console.log(line);
const bytes = (value) => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));
const IS_FIXTURE = new RegExp(`^${FIXTURE}(Bench)?(\\.rbxlx?)?$`);
const MARK = "TartLiveSameWindow";
const TARGET = "TartLivePrice";
const CALL_MS = 60_000;
const GONE_MS = 20_000;
const ENOUGH_FOR_P95 = 20;

// As https://create.roblox.com/docs/studio/mcp gives them.
const ROBLOX_COMMAND = process.platform === "win32"
	? { file: "cmd.exe", args: ["/c", "%LOCALAPPDATA%\\Roblox\\mcp.bat"], options: { windowsVerbatimArguments: true } }
	: { file: "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP", args: [], options: {} };

/** harness.mjs's client only starts Tart's kind of server. */
function stdioClient({ file, args, options: spawning }) {
	const child = spawn(file, args, { ...spawning, stdio: ["pipe", "pipe", "ignore"] });
	const waiting = new Map();
	let buffered = "";
	let nextId = 1;
	const fail = (err) => {
		for (const { reject } of waiting.values()) reject(err);
		waiting.clear();
	};
	child.stdin.on("error", () => {});
	child.once("error", fail);
	child.once("exit", (code) => fail(new Error(`the server exited (${code})`)));
	child.stdout.setEncoding("utf8").on("data", (chunk) => {
		buffered += chunk;
		for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
			const line = buffered.slice(0, end).trim();
			buffered = buffered.slice(end + 1);
			if (!line) continue;
			const message = JSON.parse(line);
			const waiter = waiting.get(message.id);
			waiting.delete(message.id);
			if (message.error) waiter?.reject(new Error(message.error.message));
			else waiter?.resolve(message.result);
		}
	});
	const write = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	const request = (method, params = {}) =>
		new Promise((resolve, reject) => {
			if (child.exitCode !== null) return reject(new Error("the server has exited"));
			const id = nextId++;
			waiting.set(id, { resolve, reject });
			write({ id, method, params });
		});
	return {
		request,
		initialize: async () => {
			const result = await request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "harness", version: "0" } });
			write({ method: "notifications/initialized" });
			return result;
		},
		// Killing cmd.exe would leave the server it started; that one goes when its input ends.
		stop: () =>
			new Promise((resolve) => {
				if (child.exitCode !== null || child.pid === undefined) return resolve();
				child.once("exit", resolve);
				child.stdin.end();
				setTimeout(() => child.kill(), 3_000).unref();
			}),
	};
}

async function within(ms, what, reply) {
	let timer;
	const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} didn't answer in ${ms / 1000} s`)), ms)));
	try {
		return await Promise.race([reply, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** What an agent pays for one job: every call, with its arguments, and every reply, failed ones too. */
class Bill {
	calls = 0;
	sent = 0;
	received = 0;
}

async function callTool(client, name, args, bill) {
	if (bill) {
		bill.calls += 1;
		bill.sent += bytes({ name, arguments: args });
	}
	const reply = await within(CALL_MS, name, client.request("tools/call", { name, arguments: args }));
	const text = (reply.content ?? []).map((block) => block.text ?? "").join("\n");
	if (bill) bill.received += bytes(text);
	if (reply.isError) throw new Error(text || `${name} failed`);
	return text;
}

/** Tart or the original, on a port that only the fixture's plugin dials. */
class CodeMode {
	constructor({ label, product, home, port, dist }) {
		this.label = label === "this" ? "tart" : "gizmo";
		this.global = product.toLowerCase();
		this.client = startClient({ env: serverEnv({ home, port, product }) }, { dist });
	}

	async open() {
		this.hello = await this.client.initialize();
	}

	async connect(waitMs) {
		const until = Date.now() + waitMs;
		for (;;) {
			const name = await this.luau("return game.Name").catch((err) => err);
			if (typeof name === "string") {
				if (!IS_FIXTURE.test(name)) throw new Refused(`${this.label} is connected to a place that isn't ${FIXTURE}`);
				return;
			}
			if (Date.now() > until) throw new Refused(`${FIXTURE} never connected to ${this.label}: ${firstLine(name.message)}`);
			await sleep(250);
		}
	}

	call(name, args, bill) {
		return callTool(this.client, name, args, bill);
	}

	luau(source) {
		return this.call("execute", { code: `return (await ${this.global}.run_luau({code:luau})).data.value`, luau: source });
	}

	async guard() {}

	close() {
		return this.client.stop();
	}
}

/** Roblox's server reaches every open window, so nothing goes out but these tools, and only to the fixture's window. */
class Roblox {
	static TOOLS = new Set(["execute_luau", "search_game_tree", "script_grep", "script_read", "multi_edit", "start_stop_play", "list_roblox_skills", "get_best_practices"]);
	label = "roblox";
	#id;

	constructor(command = ROBLOX_COMMAND) {
		this.client = stdioClient(command);
	}

	async open() {
		this.hello = await this.client.initialize();
	}

	async #fixture() {
		const { studios = [] } = JSON.parse(await callTool(this.client, "list_roblox_studios", {}));
		const ours = studios.filter(({ name }) => typeof name === "string" && IS_FIXTURE.test(name));
		if (ours.length > 1) throw new Refused(`${FIXTURE} is open in ${ours.length} windows; close all but one`);
		return ours[0]?.id;
	}

	async connect(waitMs) {
		for (const until = Date.now() + waitMs; !(this.#id = await this.#fixture()); await sleep(500)) {
			if (Date.now() > until) throw new Refused(`Roblox's server doesn't list ${FIXTURE}. Is "Enable Studio as MCP server" on?`);
		}
		const name = await this.luau("return game.Name");
		if (!IS_FIXTURE.test(name.trim().replace(/^"|"$/g, ""))) {
			this.#id = undefined;
			throw new Refused(`Roblox's server lists a window as ${FIXTURE} that isn't it`);
		}
	}

	/** An id outlives neither its window nor its place, so it is looked up again before every job. */
	async guard() {
		const id = await this.#fixture();
		if (id === undefined || id !== this.#id) {
			this.#id = undefined;
			throw new Refused(`${FIXTURE} is no longer the window it was`);
		}
	}

	async call(name, args, bill) {
		if (!Roblox.TOOLS.has(name)) throw new Refused(`${name} isn't a tool this comparison may call`);
		if ("studio_id" in args) throw new Refused("the window isn't the job's to choose");
		if (!this.#id) throw new Refused(`no window is known to be ${FIXTURE}`);
		return callTool(this.client, name, { ...args, studio_id: this.#id }, bill);
	}

	luau(source) {
		return this.call("execute_luau", { code: source, datamodel_type: "Edit" });
	}

	close() {
		return this.client.stop();
	}
}

const PARTS = `local rows={} for _,p in workspace:GetDescendants() do if p:IsA("BasePart") and p.Name~="Terrain" then table.insert(rows,{name=p.Name,y=p.Position.Y,color=p.BrickColor.Name}) end end return `;
const EDIT_SCRIPT = `for _,s in game.ServerStorage:GetDescendants() do if s:IsA("LuaSourceContainer") and string.find(s.Source,"${TARGET} = 10",1,true) then s.Source=string.gsub(s.Source,"${TARGET} = 10","${TARGET} = 25") return s:GetFullName().."\\n"..s.Source end end`;
const ON_SERVER = `local P=game:GetService("Players") local p=P:GetPlayers()[1] or P.PlayerAdded:Wait() return "server "..p.Name`;
const ON_CLIENT = `return "client "..game:GetService("Players").LocalPlayer.Name`;
const RESET = `local s=game.ServerStorage:FindFirstChild("${TARGET}") or Instance.new("ModuleScript") s.Name="${TARGET}" s.Source="local ${TARGET} = 10\\n\\nreturn ${TARGET}\\n" s.Parent=game.ServerStorage`;

const has = (...parts) => (text) => parts.every((part) => text.includes(part));
const execute = (args) => (call) => call("execute", args);
const both = (args) => ({ tart: [execute(args("tart"))], gizmo: [execute(args("gizmo"))] });
const inEdit = (code) => (call) => call("execute_luau", { code, datamodel_type: "Edit" });

/** A call into a playtest that is still loading fails. An agent would think for a while and try again; this is quicker. */
async function onceReady(attempt) {
	for (let tries = 1; ; tries++) {
		try {
			return await attempt();
		} catch (err) {
			if (tries === 40 || err instanceof Refused) throw err;
			await sleep(250);
		}
	}
}

async function robloxPlaytest(call) {
	const answers = [];
	try {
		await call("start_stop_play", { is_start: true });
		answers.push(...await Promise.all([
			onceReady(() => call("execute_luau", { code: ON_SERVER, datamodel_type: "Server" })),
			onceReady(() => call("execute_luau", { code: ON_CLIENT, datamodel_type: "Client" })),
		]));
	} finally {
		await call("start_stop_play", { is_start: false });
	}
	return answers.join("\n");
}

/** `ways` hold the best way first: the first that gives a right answer while warming up is the one timed. */
const JOBS = [
	{
		name: "round trip",
		right: has("7"),
		ways: { ...both(() => ({ luau: "return 3+4" })), roblox: [inEdit("return 3+4")] },
	},
	{
		name: "read parts, own Luau",
		right: has("Red", "Green", "Blue", "Baseplate", "20"),
		ways: { ...both(() => ({ luau: `${PARTS}rows` })), roblox: [inEdit(`${PARTS}rows`), inEdit(`${PARTS}game:GetService("HttpService"):JSONEncode(rows)`)] },
	},
	{
		name: "tree of Workspace",
		right: has("Red", "Green", "Blue", "Baseplate"),
		ways: {
			...both((global) => ({ code: `return await ${global}.get_tree({root:"Workspace"})` })),
			roblox: [(call) => call("search_game_tree", { path: "Workspace", datamodel_type: "Edit" })],
		},
	},
	{
		name: "search all scripts",
		right: has("Main", "math.sqrt"),
		ways: {
			...both((global) => ({ code: `return await ${global}.search_scripts({pattern:"math%.sqrt"})` })),
			roblox: [(call) => call("script_grep", { query: "math%.sqrt", datamodel_type: "Edit" }), (call) => call("script_grep", { query: "math.sqrt", datamodel_type: "Edit" })],
		},
	},
	{
		name: "find, change, verify: Luau",
		edits: true,
		right: has(`${TARGET} = 25`),
		ways: { ...both(() => ({ luau: EDIT_SCRIPT })), roblox: [inEdit(EDIT_SCRIPT)] },
	},
	{
		name: "find, change, verify: tools",
		edits: true,
		right: has(`${TARGET} = 25`),
		cannot: { tart: "no edit tool of its own; an agent sends the Luau above", gizmo: "no edit tool of its own; an agent sends the Luau above" },
		ways: {
			roblox: [
				async (call) => {
					const path = `game.ServerStorage.${TARGET}`;
					const found = await call("script_grep", { query: `${TARGET} = 10`, datamodel_type: "Edit" });
					if (!found.includes(TARGET)) throw new Error("script_grep didn't find the script");
					await call("multi_edit", { file_path: path, datamodel_type: "Edit", edits: [{ old_string: `${TARGET} = 10`, new_string: `${TARGET} = 25` }] });
					return call("script_read", { target_file: path, datamodel_type: "Edit" });
				},
			],
		},
	},
	{
		name: "playtest: server, client, stop",
		playtest: true,
		right: (text) => {
			const [server, client] = ["server", "client"].map((side) => new RegExp(`${side} (\\w+)`).exec(text)?.[1]);
			return server !== undefined && server === client;
		},
		ways: {
			...both((global) => ({ code: `return await ${global}.playtest({action:"run",...luau})`, luau: { server: ON_SERVER, client: ON_CLIENT } })),
			roblox: [robloxPlaytest],
		},
	},
];

/** Read once a session, so kept apart from the jobs: what each server's text sends an agent to before those jobs. */
const FIRST_READS = {
	tart: [execute({ code: `return [await tart.help("get_tree"),await tart.help("search_scripts")]` })],
	gizmo: [execute({ code: `return [await gizmo.help("get_tree"),await gizmo.help("search_scripts")]` })],
	roblox: [async (call) => [await call("list_roblox_skills", {}), await call("get_best_practices", {})].join("\n")],
};

/** The fixture's window as Tart's plugin sees it: sets it up and says when a playtest is really gone, for all three alike. */
class Keeper {
	#tart;

	constructor(tart) {
		this.#tart = tart;
	}

	luau(source) {
		return this.#tart.luau(source);
	}

	async #links() {
		return Number(await this.luau(probe("links")));
	}

	/** Ms until no playtest is linked, or undefined if one stays. */
	async settled(since) {
		while (performance.now() - since < GONE_MS) {
			if ((await this.#links().catch(() => 1)) === 0) return performance.now() - since;
			await sleep(50);
		}
		return undefined;
	}

	async endTest() {
		await this.#tart.call("execute", { code: `return await tart.playtest({action:"stop"})` }).catch(() => {});
		if ((await this.settled(performance.now())) !== undefined) return true;
		await this.#tart.call("execute", { code: `return await tart.run_luau({code:luau,context:"server",vm:"plugin"})`, luau: probe("end_test") }).catch(() => {});
		return (await this.settled(performance.now())) !== undefined;
	}

	async cleanUp() {
		const clean = (await this.settled(performance.now() - GONE_MS + 1_000)) !== undefined || (await this.endTest());
		await this.luau(`local s=game.ServerStorage:FindFirstChild("${TARGET}") if s then s:Destroy() end for _,n in {"${COMPARING}","${MARK}"} do workspace:SetAttribute(n,nil) end`);
		return clean;
	}
}

async function tryOnce(product, job, way, keeper) {
	if (job.edits) await keeper.luau(RESET);
	await product.guard();
	const bill = new Bill();
	const startedAt = performance.now();
	let problem;
	try {
		const text = await way((name, args) => product.call(name, args, bill), product);
		bill.ms = performance.now() - startedAt;
		if (!job.right(text)) problem = `a wrong answer: ${text.slice(0, 120).replaceAll("\n", " ")}`;
	} catch (err) {
		if (err instanceof Refused) throw err;
		problem = firstLine(err.message).slice(0, 160);
	}
	if (job.playtest) {
		bill.gone = await keeper.settled(startedAt);
		if (bill.gone === undefined) {
			problem ??= "it left its playtest running";
			if (!(await keeper.endTest())) throw new Refused("a playtest wouldn't end, so the rest wasn't timed");
		}
	}
	return { bill, problem };
}

/** Products take turns, and in turn go first, so whatever else this computer does hits them alike. */
async function measure(products, jobs, keeper, roundsOf) {
	const results = {};
	for (const job of jobs) {
		const rows = (results[job.name] = {});
		const racing = [];
		for (const product of products) {
			const row = (rows[product.label] = { samples: [], problems: [] });
			if (job.cannot?.[product.label]) {
				row.cannot = job.cannot[product.label];
				continue;
			}
			// The first call of a kind pays for loading, which an agent meets once.
			for (const [index, way] of job.ways[product.label].entries()) {
				const { problem } = await tryOnce(product, job, way, keeper);
				if (!problem) {
					racing.push({ product, way, row: Object.assign(row, { way: index + 1 }) });
					break;
				}
				row.problems.push(problem);
			}
			if (!row.way) row.cannot = `no right answer: ${row.problems.at(-1)}`;
		}
		for (let round = 0; round < roundsOf(job); round++) {
			for (const { product, way, row } of round % 2 ? racing.toReversed() : racing) {
				const { bill, problem } = await tryOnce(product, job, way, keeper);
				if (problem) row.problems.push(problem);
				else row.samples.push(bill);
			}
		}
		say(`      ${job.name} done`);
	}
	return results;
}

const middle = (samples, of) => percentile(samples.map(of), 0.5);

function printJobs(results) {
	say(`\n${"".padEnd(32)}${"".padEnd(8)}${"calls".padStart(6)}${"p50 ms".padStart(10)}${"p95 ms".padStart(10)}${"sent B".padStart(9)}${"recv B".padStart(9)}${"gone ms".padStart(10)}`);
	for (const [name, rows] of Object.entries(results)) {
		for (const [label, { samples, cannot, problems, way }] of Object.entries(rows)) {
			const head = `${name.padEnd(32)}${label.padEnd(8)}`;
			if (cannot || samples.length === 0) {
				say(`${head}  not scored: ${cannot ?? problems.at(-1)}`);
				continue;
			}
			const p95 = samples.length >= ENOUGH_FOR_P95 ? percentile(samples.map(({ ms }) => ms), 0.95).toFixed(1) : "-";
			const gone = samples[0].gone === undefined ? "" : middle(samples, (bill) => bill.gone).toFixed(0);
			const notes = [way > 1 && `way ${way}`, problems.length > 0 && `${problems.length} failed, last: ${problems.at(-1)}`].filter(Boolean).join("; ");
			say(`${head}${String(middle(samples, ({ calls }) => calls)).padStart(6)}${middle(samples, ({ ms }) => ms).toFixed(1).padStart(10)}${p95.padStart(10)}${String(middle(samples, ({ sent }) => sent)).padStart(9)}${String(middle(samples, ({ received }) => received)).padStart(9)}${gone.padStart(10)}${notes ? `  ${notes}` : ""}`);
		}
	}
}

/** Without a tokenizer or a paid call: four characters a token, which is rough but the same for all three. */
const tokens = (chars) => Math.round(chars / 4);

/** What of a server's text a model gets: the protocol's titles, annotations and _meta stay with the client. */
function upfront({ instructions = "" }, tools) {
	const seen = tools.map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema }));
	const always = (tool) => tool._meta?.["anthropic/alwaysLoad"] || tools.length === 1;
	const used = (tool) => always(tool) || Roblox.TOOLS.has(tool.name);
	const deferred = (keep) => instructions.length + JSON.stringify(seen.filter((_, index) => keep(tools[index]))).length + tools.filter((tool) => !keep(tool)).reduce((sum, { name }) => sum + name.length + 1, 0);
	return {
		tools: tools.length,
		instructions: bytes(instructions),
		asSent: bytes(instructions) + bytes(tools),
		model: instructions.length + JSON.stringify(seen).length,
		deferred: deferred(always),
		withJobs: deferred(used),
	};
}

function printUpfront(rows) {
	say(`\n${"before any work".padEnd(28)}${["tools", "instr. B", "as sent B", "model chars", "~tokens", "deferred ~tokens", "+ jobs' tools ~tokens"].map((title) => title.padStart(Math.max(12, title.length + 2))).join("")}`);
	for (const [label, row] of rows) {
		const cells = [row.tools, row.instructions, row.asSent, row.model, tokens(row.model), tokens(row.deferred), tokens(row.withJobs)];
		say(`${label.padEnd(28)}${cells.map((cell, index) => String(cell).padStart([12, 12, 12, 13, 12, 18, 23][index])).join("")}`);
	}
}

const listTools = async (client) => (await client.request("tools/list")).tools;

async function offlineUpfront() {
	const rows = [];
	const inSandbox = async (label, product, dist, manifest) => {
		if (!existsSync(join(dist, "index.js"))) return say(`${label}: ${dist} isn't built`);
		const box = await sandbox();
		if (manifest) writeFileSync(join(box.home, "tools.json"), JSON.stringify(manifest));
		const client = startClient({ env: { ...serverEnv({ home: box.home, port: box.port, product }), ...(manifest && { GIZMO_LIST_OFFLINE: "1" }) } }, { dist });
		try {
			rows.push([label, upfront(await client.initialize(), await listTools(client))]);
		} finally {
			await client.stop();
			box.remove();
		}
	};
	await inSandbox("tart", "Tart", join(REPO, "server", "dist"));
	const dist = join(options.original, "server", "dist");
	await inSandbox("gizmo, never connected", "Gizmo", dist);
	// The original's list grows by a place's tools once one connects, so it is told of one, and to list what isn't open.
	const tools = execFileSync("lune", ["run", join(REPO, "server", "scripts", "agent-bench", "tools.luau")], { cwd: options.original, encoding: "utf8" });
	await inSandbox("gizmo, place connected", "Gizmo", dist, { place: { placeName: FIXTURE, tools: JSON.parse(tools), updatedAt: new Date().toISOString() } });
	const client = stdioClient(ROBLOX_COMMAND);
	try {
		rows.push(["roblox", upfront(await within(CALL_MS, "Roblox's server", client.initialize()), await listTools(client))]);
	} finally {
		await client.stop();
	}
	printUpfront(rows);
}

async function live() {
	const builds = ["this", "original"].map((label) => preparedBuild(label) ?? say(`no prepared build of ${label}`));
	if (builds.includes(undefined)) throw new Refused("run node server/scripts/live/run.mjs --prepare first");
	const [tart, gizmo] = builds.map((build) => new CodeMode(build));
	const products = [tart, gizmo, new Roblox()];
	const roblox = products[2];
	const keeper = new Keeper(tart);
	let connected = false;
	let interrupted = false;
	const end = async () => {
		const clean = !connected || (await keeper.cleanUp().catch((err) => say(`clean-up: ${firstLine(err.message)}`)));
		say(`${clean ? "pass" : "FAIL"}  clean`);
		if (!clean) process.exitCode = 1;
		await Promise.all(products.map((product) => product.close()));
	};
	process.once("SIGINT", () => {
		interrupted = true;
		void end().then(() => process.exit(130));
	});
	try {
		for (const product of products) await product.open();
		const waitMs = Number(options.wait) * 1000;
		say(`>>    Open ${FIXTURE_FILE} in Studio if it isn't, with the plugins from --prepare installed.`);
		await tart.connect(waitMs);
		connected = true;
		const mark = randomUUID();
		await keeper.luau(`workspace:SetAttribute("${COMPARING}",true) workspace:SetAttribute("${MARK}","${mark}")`);
		for (const product of [gizmo, roblox]) {
			await product.connect(waitMs);
			await sameWindow(product, mark);
		}
		say(`all three are in the same window: tart ${builds[0].builtFrom}; gizmo ${builds[1].builtFrom}`);
		const upfronts = [];
		for (const product of products) upfronts.push([product.label, upfront(product.hello, await listTools(product.client))]);
		const roundsOf = (job) => Number(job.playtest ? options.playtests : job.once ? 3 : options.rounds);
		const jobs = [{ name: "read once a session", once: true, right: (text) => text.length > 0, ways: FIRST_READS }, ...JOBS];
		const results = await measure(products, jobs, keeper, roundsOf);
		mkdirSync(OUT, { recursive: true });
		writeFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), builds: builds.map(({ builtFrom }) => builtFrom), roblox: roblox.hello.serverInfo, upfront: Object.fromEntries(upfronts), results }, null, "\t"));
		printUpfront(upfronts);
		printJobs(results);
		say(`\nevery sample is in ${RESULTS}`);
	} finally {
		if (!interrupted) await end();
	}
}

async function sameWindow(product, mark) {
	const seen = await product.luau(`return workspace:GetAttribute("${MARK}")`);
	if (!seen.includes(mark)) throw new Refused(`${product.label} is in another window than tart`);
}

/** A stand-in for Roblox's server, in the shapes the real one answered in on 2026-12-24. `mode` says which windows are open. */
async function fakeRoblox(mode) {
	const window = (id, name) => ({ id, name, file: name, mode: "Edit", persistedToCloud: false });
	const ours = window("ours", `${FIXTURE}.rbxl`);
	const other = window("other", "Somebody's Game");
	const windows = {
		usual: [{ id: "gone", name: null, responsive: false }, other, ours],
		alone: [other],
		lookalike: [other, window("ours", `${FIXTURE} of Somebody`)],
		twice: [ours, window("ours2", `${FIXTURE}.rbxl`)],
		liar: [ours],
		moves: [ours],
	}[mode];
	const touched = [];
	let source = `local ${TARGET} = 10`;
	let playing = false;
	let refusals = 0;
	const answers = {
		list_roblox_studios: () => {
			if (mode === "moves" && touched.length > 1) windows[0].id = "moved";
			return JSON.stringify({ studios: windows });
		},
		execute_luau: ({ code, datamodel_type }) => {
			if (datamodel_type !== "Edit") {
				if (!playing || ++refusals < 3) throw new Error(`${datamodel_type} is not available`);
				return `${datamodel_type.toLowerCase()} Player1`;
			}
			if (code === "return game.Name") return mode === "liar" ? "Somebody's Game" : ours.name;
			if (code.includes(MARK)) return process.env.FAKE_MARK;
			if (code === EDIT_SCRIPT) return `local ${TARGET} = 25`;
			if (code.startsWith(PARTS)) return code.includes("JSONEncode") ? "Red Green Blue Baseplate 20" : "table: 0x1";
			return "7";
		},
		search_game_tree: () => "Red Green Blue Baseplate",
		script_grep: ({ query }) => (query.includes(TARGET) ? source : "Main: math.sqrt"),
		multi_edit: ({ edits: [{ old_string, new_string }] }) => (source = source.replace(old_string, new_string)),
		script_read: () => source,
		start_stop_play: ({ is_start }) => ((playing = is_start), (refusals = 0), "ok"),
		list_roblox_skills: () => "skills",
		get_best_practices: () => "practices",
		touched: () => JSON.stringify(touched),
	};
	let buffered = "";
	for await (const chunk of process.stdin) {
		buffered += chunk;
		const lines = buffered.split("\n");
		buffered = lines.pop();
		for (const line of lines) {
			const { id, method, params } = JSON.parse(line);
			if (id === undefined) continue;
			let result = method === "initialize" ? { serverInfo: { name: "fake" }, instructions: "fake" } : { tools: [] };
			if (method === "tools/call") {
				const { name, arguments: args } = params;
				if (args.studio_id) touched.push([name, args.studio_id]);
				try {
					result = { content: [{ type: "text", text: String(answers[name](args)) }], isError: false };
				} catch (err) {
					result = { content: [{ type: "text", text: err.message }], isError: true };
				}
			}
			process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
		}
	}
}

async function selfTest() {
	const mark = randomUUID();
	const kept = [];
	const keeper = { luau: async (source) => kept.push(source), settled: async () => 5, endTest: async () => true };
	const open = async (mode) => {
		const roblox = new Roblox({ file: process.execPath, args: [SELF, "--fake-roblox", mode], options: { env: { ...process.env, FAKE_MARK: mark } } });
		await roblox.open();
		return roblox;
	};
	const touched = async (roblox) => JSON.parse(await callTool(roblox.client, "touched", {}));
	const checks = {
		"only the fixture's window is touched, whatever else is open": async () => {
			const roblox = await open("usual");
			await assert.rejects(roblox.luau("return 1"), Refused);
			await roblox.connect(1_000);
			await sameWindow(roblox, mark);
			await assert.rejects(sameWindow(roblox, "another window's"), Refused);
			const results = await measure([roblox], JOBS, keeper, () => 2);
			for (const [name, { roblox: row }] of Object.entries(results)) assert.equal(row.samples.length, 2, `${name}: ${row.cannot ?? row.problems}`);
			const calls = Object.fromEntries(Object.entries(results).map(([name, { roblox: row }]) => [name, row.samples[0].calls]));
			assert.equal(calls["round trip"], 1);
			assert.equal(calls["find, change, verify: tools"], 3);
			assert.equal(calls["playtest: server, client, stop"], 6, "two reads that came too early count too");
			assert.equal(results["read parts, own Luau"].roblox.way, 2);
			const { sent, received } = results["round trip"].roblox.samples[0];
			assert.equal(sent, bytes({ name: "execute_luau", arguments: { code: "return 3+4", datamodel_type: "Edit", studio_id: "ours" } }));
			assert.equal(received, 1);
			assert.ok(kept.includes(RESET));
			await assert.rejects(roblox.call("close_place", {}), Refused);
			await assert.rejects(roblox.call("execute_luau", { code: "", studio_id: "other" }), Refused);
			assert.deepEqual([...new Set((await touched(roblox)).map(([, id]) => id))], ["ours"]);
			return roblox;
		},
		"a wrong answer isn't scored": async () => {
			const roblox = await open("usual");
			await roblox.connect(1_000);
			const { job } = await measure([roblox], [{ name: "job", right: () => false, ways: { roblox: [inEdit("return 1")] } }], keeper, () => 2);
			assert.match(job.roblox.cannot, /no right answer/);
			assert.equal(job.roblox.samples.length, 0);
			return roblox;
		},
		"it stops once the window it knew is another": async () => {
			const roblox = await open("moves");
			await roblox.connect(1_000);
			await assert.rejects(measure([roblox], JOBS, keeper, () => 3), Refused);
			await assert.rejects(roblox.luau("return 1"), Refused);
			return roblox;
		},
	};
	for (const [mode, most] of Object.entries({ alone: 0, lookalike: 0, twice: 0, liar: 1 })) {
		checks[`it refuses: ${mode}`] = async () => {
			const roblox = await open(mode);
			await assert.rejects(roblox.connect(100), Refused);
			await assert.rejects(roblox.luau("return 1"), Refused);
			assert.equal((await touched(roblox)).length, most);
			return roblox;
		};
	}
	for (const [name, check] of Object.entries(checks)) {
		try {
			await (await check()).close();
			say(`pass  ${name}`);
		} catch (err) {
			say(`FAIL  ${name}\n${err.stack}`);
			process.exitCode = 1;
		}
	}
	process.exit();
}

async function main() {
	if (options.help) return say(USAGE);
	if (options["fake-roblox"]) return fakeRoblox(options["fake-roblox"]);
	if (options["self-test"]) return selfTest();
	if (options.upfront) return offlineUpfront();
	return live();
}

await main().catch((err) => {
	console.error(err instanceof Refused ? `refused: ${err.message}` : err);
	process.exitCode = 2;
});
