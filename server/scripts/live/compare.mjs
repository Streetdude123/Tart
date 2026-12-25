// The same jobs on Tart, the original it came from and Roblox's own Studio MCP server, each used the way its own text asks.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, startClient } from "../harness.mjs";
import { COMPARING, FIXTURE, FIXTURE_FILE, OUT, REPO, preparedBuild } from "./build.mjs";
import { TARGET, measureAll, printJobs } from "./jobs.mjs";
import { CodeMode, Roblox, bytes } from "./products.mjs";
import { Refused, firstLine, serverEnv } from "./studio.mjs";

const RESULTS = join(OUT, "compare.json");
const MARK = "TartLiveSameWindow";

const say = (line) => console.log(line);

/** Without a tokenizer or a paid call: four characters a token, which is rough but the same for all three. */
const tokens = (chars) => Math.round(chars / 4);

/** What of a server's text a model gets: the protocol's titles, annotations and _meta stay with the client. */
function costOf({ instructions = "" }, tools) {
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

export async function upfront(original) {
	const rows = [];
	const inSandbox = async (label, product, dist, manifest) => {
		if (!existsSync(join(dist, "index.js"))) return say(`${label}: ${dist} isn't built`);
		const box = await sandbox();
		if (manifest) writeFileSync(join(box.home, "tools.json"), JSON.stringify(manifest));
		const client = startClient({ env: { ...serverEnv({ home: box.home, port: box.port, product }), ...(manifest && { GIZMO_LIST_OFFLINE: "1" }) } }, { dist });
		try {
			rows.push([label, costOf(await client.initialize(), await listTools(client))]);
		} finally {
			await client.stop();
			box.remove();
		}
	};
	await inSandbox("tart", "Tart", join(REPO, "server", "dist"));
	const dist = join(original, "server", "dist");
	await inSandbox("gizmo, never connected", "Gizmo", dist);
	// The original's list grows by a place's tools once one connects, so it is told of one, and to list what isn't open.
	const tools = execFileSync("lune", ["run", join(REPO, "server", "scripts", "agent-bench", "tools.luau")], { cwd: original, encoding: "utf8" });
	await inSandbox("gizmo, place connected", "Gizmo", dist, { place: { placeName: FIXTURE, tools: JSON.parse(tools), updatedAt: new Date().toISOString() } });
	const roblox = new Roblox();
	try {
		await roblox.open();
		rows.push([roblox.label, costOf(roblox.hello, await listTools(roblox.client))]);
	} finally {
		await roblox.close();
	}
	printUpfront(rows);
}

/** In a window that has both plugins. */
export async function compare(options, window) {
	const builds = ["this", "original"].map(preparedBuild);
	const [tart, original] = builds.map((build) => new CodeMode(build));
	const others = [original, ...(options["no-roblox"] ? [] : [new Roblox()])];
	const products = [tart, ...others];
	let connected = false;
	let interrupted = false;
	const cleanUp = async () => {
		const ended = await tart.cleanUp();
		await tart.luau(`local s=game.ServerStorage:FindFirstChild("${TARGET}") if s then s:Destroy() end for _,n in {"${COMPARING}","${MARK}"} do workspace:SetAttribute(n,nil) end`);
		return ended;
	};
	const end = async () => {
		const { clean, detail } = connected ? await cleanUp().catch((err) => ({ clean: false, detail: firstLine(err.message) })) : { clean: true, detail: "nothing was touched" };
		say(`${clean ? "pass" : "FAIL"}  clean  ${detail}`);
		window.isBusy = !clean;
		if (!clean) process.exitCode = 1;
		await Promise.all(products.map((product) => product.close()));
	};
	// In a window of the run's own the guard sees to it.
	if (!window.isOwn) process.once("SIGINT", () => {
		interrupted = true;
		void end().then(() => process.exit(130));
	});
	try {
		for (const product of products) await product.open();
		const waitMs = Number(options.wait) * 1000;
		await tart.connect(waitMs, () => window.isOwn || say(`>>    Open ${FIXTURE_FILE} in Studio, with the plugins installed.`));
		connected = true;
		const mark = randomUUID();
		await tart.luau(`workspace:SetAttribute("${COMPARING}",true) workspace:SetAttribute("${MARK}","${mark}")`);
		for (const product of others) {
			await product.connect(waitMs);
			const seen = await product.luau(`return workspace:GetAttribute("${MARK}")`);
			if (!String(seen).includes(mark)) throw new Refused(`${product.label} is in another window than tart`);
		}
		say(`all are in the same window: ${[tart, original].map(({ label }, index) => `${label} ${builds[index].builtFrom}`).join("; ")}`);
		const upfronts = [];
		for (const product of products) upfronts.push([product.label, costOf(product.hello, await listTools(product.client))]);
		const roundsOf = (job) => Math.min(job.rounds ?? Infinity, Number(job.playtest ? options.playtests : options.rounds ?? 40));
		const results = await measureAll(products, tart, roundsOf, say);
		mkdirSync(OUT, { recursive: true });
		const servers = Object.fromEntries(products.map(({ label, hello }) => [label, hello.serverInfo]));
		writeFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), builds: builds.map(({ builtFrom }) => builtFrom), servers, upfront: Object.fromEntries(upfronts), results }, null, "\t"));
		printUpfront(upfronts);
		printJobs(results, say, tart.label, original.label);
		say(`\nevery sample is in ${RESULTS}`);
	} finally {
		if (!interrupted) await end();
	}
}
