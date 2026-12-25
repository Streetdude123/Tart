// The same jobs on Tart, the original it came from and Roblox's own Studio MCP server, each used the way its own text asks.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toolsOf } from "../agent-bench/sim/window.mjs";
import { sandbox, startClient } from "../harness.mjs";
import { COMPARING, FIXTURE, OUT, REPO, preparedBuild } from "./build.mjs";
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

const COLUMNS = ["tools", "instr. B", "as sent B", "model chars", "~tokens", "deferred ~tokens", "+ jobs' tools ~tokens"].map((title) => [title, Math.max(12, title.length + 2)]);

function printUpfront(rows) {
	say(`\n${"before any work".padEnd(28)}${COLUMNS.map(([title, width]) => title.padStart(width)).join("")}`);
	for (const [label, row] of rows) {
		const cells = [row.tools, row.instructions, row.asSent, row.model, tokens(row.model), tokens(row.deferred), tokens(row.withJobs)];
		say(`${label.padEnd(28)}${cells.map((cell, index) => String(cell).padStart(COLUMNS[index][1])).join("")}`);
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
	await inSandbox("gizmo, place connected", "Gizmo", dist, { place: { placeName: FIXTURE, tools: toolsOf({ repo: original }), updatedAt: new Date().toISOString() } });
	const roblox = new Roblox();
	try {
		await roblox.open();
		rows.push([roblox.label, costOf(roblox.hello, await listTools(roblox.client))]);
	} finally {
		await roblox.close();
	}
	printUpfront(rows);
}

/** Ends any playtest and takes out what the jobs put in the place. */
export async function clearAway(tart) {
	const ended = await tart.cleanUp();
	await tart.luau(`local s=game.ServerStorage:FindFirstChild("${TARGET}") if s then s:Destroy() end for _,n in {"${COMPARING}","${MARK}"} do workspace:SetAttribute(n,nil) end`);
	return ended;
}

/** In a window that has both plugins, with `tart` connected to it. */
export async function compare(tart, options, window) {
	const original = new CodeMode(preparedBuild("original"));
	const others = [original, ...(options["no-roblox"] ? [] : [new Roblox()])];
	const products = [tart, ...others];
	try {
		const mark = randomUUID();
		await tart.luau(`workspace:SetAttribute("${COMPARING}",true) workspace:SetAttribute("${MARK}","${mark}")`);
		await Promise.all(others.map((product) => product.open()));
		for (const product of others) {
			await product.connect(Number(options.wait) * 1000);
			const seen = await product.luau(`return workspace:GetAttribute("${MARK}")`);
			if (!String(seen).includes(mark)) throw new Refused(`${product.label} is in another window than tart`);
		}
		say(`all are in the same window: ${[tart, original].map(({ label, builtFrom }) => `${label} ${builtFrom}`).join("; ")}`);
		const upfronts = [];
		for (const product of products) upfronts.push([product.label, costOf(product.hello, await listTools(product.client))]);
		const roundsOf = (job) => Math.min(job.rounds ?? Infinity, Number(job.playtest ? options.playtests : options.rounds ?? 40));
		const results = await Promise.race([measureAll(products, tart, roundsOf, say), window.lost.then(() => Promise.reject(new Refused("the fixture's Studio window closed")))]);
		mkdirSync(OUT, { recursive: true });
		const servers = Object.fromEntries(products.map(({ label, hello }) => [label, hello.serverInfo]));
		writeFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), builds: [tart, original].map(({ builtFrom }) => builtFrom), servers, upfront: Object.fromEntries(upfronts), results }, null, "\t"));
		printUpfront(upfronts);
		printJobs(results, say, tart.label, original.label);
		say(`\nevery sample is in ${RESULTS}`);
	} finally {
		if (!window.isLost) {
			const { clean, detail } = await clearAway(tart).catch((err) => ({ clean: false, detail: firstLine(err.message) }));
			say(`${clean ? "pass" : "FAIL"}  clean  ${detail}`);
			window.isBusy = !clean;
			if (!clean) process.exitCode = 1;
		}
		await Promise.all(others.map((product) => product.close()));
	}
}
