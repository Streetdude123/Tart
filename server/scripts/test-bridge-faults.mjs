// What one connection sends must stay that connection's problem.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import { PROTOCOL_VERSION } from "../dist/protocol.js";
import { connectPlugin, pluginTools, sandbox, startClient, textOf, wait } from "./harness.mjs";

const entry = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
const LARGE = 9_000_000;

async function withBridge(t, env = {}) {
	const box = await sandbox();
	Object.assign(box.env, env);
	const bridge = spawn(process.execPath, [entry, "--bridge"], { env: box.env, stdio: ["ignore", "ignore", "pipe"] });
	let printed = "";
	bridge.stderr.on("data", (chunk) => (printed += chunk));
	t.after(() => {
		bridge.kill();
		box.remove();
	});
	return { box, bridge, printed: () => printed };
}

/** Sends `frames` on a connection of their own and waits until the bridge has answered or dropped it. */
function say(box, frames) {
	return new Promise((resolve) => {
		const socket = new WebSocket(`ws://127.0.0.1:${box.port}`);
		const heard = [];
		const done = () => {
			clearTimeout(timer);
			socket.terminate();
			resolve(heard);
		};
		const timer = setTimeout(done, 300);
		socket.on("open", () => frames.forEach((frame) => socket.send(frame)));
		socket.on("message", (raw) => heard.push(JSON.parse(raw.toString())));
		socket.on("close", done);
		socket.on("error", done);
	});
}

function get(box, path) {
	return new Promise((resolve) => {
		const asked = request({ host: "127.0.0.1", port: box.port, path }, (reply) => resolve(reply.resume().statusCode));
		asked.on("error", (err) => resolve(err.code));
		asked.end();
	});
}

test("nothing a connection sends ends the bridge", async (t) => {
	const { box, bridge, printed } = await withBridge(t);
	const window = await connectPlugin(box);
	const token = readFileSync(join(box.home, "token"), "utf8").trim();
	const hello = (params) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/hello", params });
	const accepted = hello({ token, protocolVersion: PROTOCOL_VERSION, sessionId: "odd", placeId: "9", placeName: "Odd", tools: [] });
	const alive = (what) => assert.equal(bridge.exitCode, null, `${what} ended it:\n${printed()}`);

	for (const frame of ["null", "5", "[]", hello({ token: "é".repeat(token.length) }), hello(null)]) {
		await say(box, [frame]);
		alive(frame);
	}
	assert.equal(await get(box, "//"), 426);
	alive("GET //");
	for (const odd of [{ id: 2, method: 5 }, { id: 2, method: "tool/progress" }, { id: 2, result: { content: [null] } }]) {
		const socket = new WebSocket(`ws://127.0.0.1:${box.port}`);
		await new Promise((resolve) => socket.once("open", resolve));
		socket.send(accepted);
		await new Promise((resolve) => socket.once("message", resolve));
		socket.send(JSON.stringify(odd));
		await wait(100);
		socket.terminate();
		alive(JSON.stringify(odd));
	}
	assert.equal((await window.request("test/status")).error, undefined);
});

test("a call too large for one frame, but not for the bridge, reaches Studio once, through a shared bridge", { timeout: 30_000 }, async (t) => {
	const { box } = await withBridge(t, { TART_MAX_MESSAGE_MB: "10" });
	const studio = await connectPlugin(box, { onCall: ({ arguments: { code } }) => ({ content: [{ type: "text", text: `got ${code.length}` }] }) });
	const session = startClient(box);
	t.after(() => session.stop());
	await session.initialize();
	const run = (length) => session.execute({ code: `return tart.run_luau({ code: "x".repeat(${length}), format: "text" })` });
	const answer = await run(LARGE);
	assert.equal(textOf(answer), `got ${LARGE}`);
	assert.equal(studio.calls.length, 1);
	const tooLarge = await run(LARGE + 2_000_000);
	assert.match(textOf(tooLarge), /It is \d+ MB and Tart's bridge takes 10 MB, so nothing was sent to Studio/);
});

test("whatever the server sends Studio past what one frame takes comes in parts", async (t) => {
	const { box } = await withBridge(t);
	const text = "x".repeat(5_000_000);
	const studio = await connectPlugin(box, { onCall: () => ({ content: [{ type: "text", text }] }) });
	const { result } = await studio.request("tool/invoke", { name: "run_luau", arguments: { code: "x" } });
	assert.equal(result.result.content[0].text, text);
	assert.ok(studio.largestFrame() < 4.1 * 1024 * 1024, `a frame of ${studio.largestFrame()} bytes`);
});

test("a call that costs Studio its connection each time it is sent ends at its own timeoutSeconds, not at the tool's limit", { timeout: 60_000 }, async (t) => {
	const { box } = await withBridge(t);
	const { close } = await connectPlugin(box, { placeName: "Other" });
	await close();
	const params = { token: readFileSync(join(box.home, "token"), "utf8").trim(), protocolVersion: PROTOCOL_VERSION, sessionId: "fragile", placeId: "9", placeName: "Fragile", tools: pluginTools };
	let drops = 0;
	const dial = () => {
		if (t.signal.aborted) return;
		const socket = new WebSocket(`ws://127.0.0.1:${box.port}`);
		t.after(() => socket.terminate());
		socket.on("error", () => {});
		socket.on("open", () => socket.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/hello", params })));
		socket.on("message", (raw) => {
			if (!raw.toString().includes('"tool/call"')) return;
			drops += 1;
			socket.terminate();
			setTimeout(dial, 1_000);
		});
	};
	dial();
	const session = startClient(box);
	t.after(() => session.stop());
	await session.initialize();
	const startedAt = Date.now();
	const answer = await session.execute({ code: 'return tart.run_luau({ code: "fatal", timeoutSeconds: 1, format: "text" })' });
	const took = Date.now() - startedAt;
	assert.match(textOf(answer), /did not finish before its deadline/);
	assert.ok(took < 30_000, `it took ${took} ms`);
	assert.ok(drops > 1, "the connection never dropped twice, so this proves nothing");
});

test("a request past the SDK's own 10 MB runs, and one past Tart's limit is refused and the next still answered", { timeout: 60_000 }, async (t) => {
	const { box } = await withBridge(t, { TART_MAX_MESSAGE_MB: "20" });
	const session = startClient(box, { env: { TART_MAX_MESSAGE_MB: "20" } });
	t.after(() => session.stop());
	await session.initialize();
	const run = (length) => session.execute({ code: "return luau.length", luau: "x".repeat(length) });
	assert.equal(textOf(await run(12_000_000)), "12000000");
	await assert.rejects(run(22_000_000), /that request is 21 MB and Tart takes 20 MB, so nothing ran/);
	assert.equal(textOf(await run(5)), "5");
});

test("a plugin or session of another version is told to update both, in one line", async (t) => {
	const { box } = await withBridge(t);
	await (await connectPlugin(box)).close();
	const token = readFileSync(join(box.home, "token"), "utf8").trim();
	for (const [who, params] of [["the plugin", { protocolVersion: 3 }], ["the plugin", {}], ["this session", { protocolVersion: 3, role: "proxy" }]]) {
		const socket = new WebSocket(`ws://127.0.0.1:${box.port}`);
		await once(socket, "open");
		socket.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/hello", params: { token, ...params } }));
		const { error } = JSON.parse((await once(socket, "message"))[0]);
		assert.equal(error.message, `${who} is version ${params.protocolVersion ?? "unknown"} and the server ${PROTOCOL_VERSION}: update both from the same clone`);
		await once(socket, "close");
	}
});

/** An edit window with one playtest DataModel linked, as the frames on its socket. */
async function linkedWindow(t, box, word = "ready") {
	const { close } = await connectPlugin(box);
	await close();
	const token = readFileSync(join(box.home, "token"), "utf8").trim();
	const open = async (url) => {
		const socket = new WebSocket(url);
		const heard = [];
		const waiting = new Set();
		socket.on("message", (raw) => {
			heard.push(raw.toString());
			for (const check of waiting) check();
		});
		t.after(() => socket.terminate());
		await once(socket, "open");
		const next = (what, pattern) =>
			new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error(`no ${what} among ${heard.join("\n")}`)), 3_000);
				const check = () => {
					const found = heard.map((text) => pattern.exec(text)).find(Boolean);
					if (!found) return;
					clearTimeout(timer);
					waiting.delete(check);
					resolve(found);
				};
				waiting.add(check);
				check();
			});
		return { socket, heard, next };
	};
	const window = await open(`ws://127.0.0.1:${box.port}`);
	const tools = [{ name: "reply", description: "x", inputSchema: { type: "object" } }];
	window.socket.send(JSON.stringify({ id: 1, method: "session/hello", params: { token, protocolVersion: PROTOCOL_VERSION, sessionId: "w", placeId: "1", placeName: "W", tools } }));
	await window.next("welcome", /"ok":true/);
	window.socket.send("peer 1 +");
	if (word) window.socket.send(`peer 1 ${word}`);
	const [, address] = await window.next("address", /^peer 1 socket (\S+)$/);
	const hello = JSON.stringify({ id: 1, method: "session/hello", params: { sessionId: "p", role: "server" } });
	return { window, address, hello, open };
}

test("what a playtest DataModel asked for is cancelled when its own socket drops", async (t) => {
	const { box } = await withBridge(t);
	const { window, address, hello, open } = await linkedWindow(t, box);
	const own = await open(address);
	own.socket.send(hello);
	await own.next("welcome", /"ok":true/);
	own.socket.send(JSON.stringify({ id: 2, method: "tool/invoke", params: { name: "reply", arguments: { context: "plugin" } } }));
	const [, id] = await window.next("call", /"id":"([^"]+)","method":"tool\/call"/);
	own.socket.terminate();
	await window.next("cancel", new RegExp(`"method":"tool/cancel","params":{"id":"${id}"}`));
});

test("a client's hello waits until its window has said which client it is", async (t) => {
	const { box } = await withBridge(t);
	const { window, address, open } = await linkedWindow(t, box, "");
	const own = await open(address);
	own.socket.send(JSON.stringify({ id: 1, method: "session/hello", params: { sessionId: "p", role: "client" } }));
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.deepEqual(own.heard, []);
	window.socket.send("peer 1 ready 3");
	await own.next("welcome", /"ok":true.*"player":3/);
});

test("a client whose link goes before its number came is cut off, not refused", async (t) => {
	const { box } = await withBridge(t);
	const { window, address, open } = await linkedWindow(t, box, "");
	const own = await open(address);
	own.socket.send(JSON.stringify({ id: 1, method: "session/hello", params: { sessionId: "p", role: "client" } }));
	const closed = once(own.socket, "close");
	window.socket.send("peer 1 -");
	await closed;
	assert.deepEqual(own.heard, []);
});

test("an address Studio didn't use is worth nothing once its DataModel says it stays on the link", async (t) => {
	const { box } = await withBridge(t);
	const { window, address, hello } = await linkedWindow(t, box);
	window.socket.send(`peer 1 ${hello}`);
	await window.next("welcome", /^peer 1 .*"ok":true/);
	window.socket.send("peer 1 stay");
	window.socket.send('{"jsonrpc":"2.0","id":"after","method":"echo"}');
	await window.next("echo", /"after"/);
	const late = new WebSocket(address);
	const [outcome] = await Promise.race([once(late, "error"), once(late, "open")]);
	late.terminate();
	assert.match(String(outcome?.message), /Unexpected server response: 401/);
});

test("another program on Tart's port is named, whether it says nothing or something else", async (t) => {
	const silent = (port) => createServer((socket) => void socket.on("error", () => {})).listen(port, "127.0.0.1");
	const chatty = (port) => new WebSocketServer({ host: "127.0.0.1", port }).on("connection", (socket) => socket.send("hello"));
	await Promise.all([silent, chatty].map(async (start) => {
		const box = await sandbox();
		const other = start(box.port);
		const session = startClient(box);
		t.after(async () => {
			await session.stop();
			other.close();
			box.remove();
		});
		await session.initialize();
		assert.match(textOf(await session.execute({ code: "return tart.places()" })), /is held by something that isn't answering as Tart/);
	}));
});

test("a copy of the server outside a clone runs on a machine without git", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "tart-no-git-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dist = join(root, "server", "dist");
	mkdirSync(dist, { recursive: true });
	for (const file of ["config.js", "server-update.js"]) copyFileSync(join(dirname(entry), file), join(dist, file));
	writeFileSync(join(root, "package.json"), '{"type":"module"}');
	// Windows gives a new process its own ProgramFiles back, so it's cleared from inside.
	const code = `process.env.PATH = process.env.ProgramFiles = process.env.LOCALAPPDATA = "";
		const { gitProblem } = await import(${JSON.stringify(pathToFileURL(join(dist, "server-update.js")).href)});
		await new Promise((resolve) => setTimeout(resolve, 200));
		console.log(await gitProblem());`;
	const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, TART_GIT: "" }, stdio: ["ignore", "pipe", "ignore"] });
	let printed = "";
	child.stdout.on("data", (chunk) => (printed += chunk));
	await once(child, "close");
	assert.match(printed, /isn't a git clone/);
});

test("a script's file is the one in the project of the chat that asked, whoever started the bridge", async (t) => {
	const { box } = await withBridge(t);
	const path = ["ReplicatedStorage", "Shop"];
	const write = (source) => studio.request("source/write", { path, className: "ModuleScript", source });
	let meet = Promise.resolve();
	const studio = await connectPlugin(box, {
		onCall: async ({ name, arguments: { script, source, code } }) => {
			await meet;
			const { error, result } = code ? await studio.request("tool/invoke", { name: "apply_fix", arguments: { script: "nested", source: code } }) : await write(source);
			return { content: [{ type: "text", text: error?.message ?? (script === undefined ? "passed on" : result.file) }] };
		},
	});
	const chat = async (hasProject) => {
		const root = mkdtempSync(join(tmpdir(), "tart-project-"));
		const file = join(root, "src", "Shop.luau");
		mkdirSync(dirname(file));
		writeFileSync(file, "old");
		if (hasProject) writeFileSync(join(root, "default.project.json"), JSON.stringify({ tree: { ReplicatedStorage: { $path: "src" } } }));
		const client = startClient(box, { cwd: root });
		t.after(async () => {
			await client.stop();
			rmSync(root, { recursive: true, force: true, maxRetries: 5 });
		});
		await client.initialize();
		return {
			fix: async (source) => textOf(await client.execute({ code: `return tart.apply_fix({ script: "x", source: "${source}" })` })),
			nest: async (code) => textOf(await client.execute({ code: `return tart.run_luau({ code: "${code}", format: "text" })` })),
			saved: () => readFileSync(file, "utf8"),
		};
	};
	const [first, second, none] = await Promise.all([chat(true), chat(true), chat(false)]);
	await first.fix("one");
	await second.fix("two");
	assert.deepEqual([first.saved(), second.saved()], ["one", "two"]);
	assert.equal(await second.nest("three"), "passed on");
	assert.deepEqual([first.saved(), second.saved()], ["one", "three"]);
	assert.match(await none.fix("four"), /Rojo project/);

	const before = studio.calls.length;
	let go;
	meet = new Promise((resolve) => (go = resolve));
	const both = [first.fix("five"), second.fix("five")];
	while (studio.calls.length < before + 2) await wait(5);
	go();
	for (const answer of await Promise.all(both)) assert.match(answer, /Shop\.luau|other project/);
	assert.ok([first.saved(), second.saved()].filter((source) => source === "five").length < 2);
});

test("a session the bridge refuses soon says why, and stays to say it again", async (t) => {
	const { box, printed } = await withBridge(t);
	await connectPlugin(box);
	const elsewhere = await sandbox();
	const session = startClient({ env: { ...elsewhere.env, TART_PORT: String(box.port) } });
	t.after(async () => {
		await session.stop();
		elsewhere.remove();
	});
	await session.initialize();
	while (!printed().includes("bad token")) await wait(20);
	for (let ask = 0; ask < 2; ask++) {
		const asked = Date.now();
		assert.match(textOf(await session.execute({ code: "return tart.places()" })), /refused this session \(invalid token\)\. Nothing was sent to Studio/);
		assert.ok(Date.now() - asked < 10_000);
	}
});
