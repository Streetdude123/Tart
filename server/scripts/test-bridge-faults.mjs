// What one connection sends must stay that connection's problem.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { connectPlugin, sandbox, startClient } from "./harness.mjs";

const entry = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
const textOf = (reply) => reply.content.map((block) => block.text).join("\n");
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

function get(box, path, headers = {}) {
	return new Promise((resolve) => {
		const asked = request({ host: "127.0.0.1", port: box.port, path, headers }, (reply) => resolve(reply.resume().statusCode));
		asked.on("error", (err) => resolve(err.code));
		asked.end();
	});
}

test("nothing a connection sends ends the bridge", async (t) => {
	const { box, bridge, printed } = await withBridge(t);
	const window = await connectPlugin(box);
	const token = readFileSync(join(box.home, "token"), "utf8").trim();
	const hello = (params) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/hello", params });
	const accepted = hello({ token, protocolVersion: 3, sessionId: "odd", placeId: "9", placeName: "Odd", tools: [] });
	const alive = (what) => assert.equal(bridge.exitCode, null, `${what} ended it:\n${printed()}`);

	for (const frame of ["null", "5", "[]", hello({ token: "é".repeat(token.length) }), hello(null)]) {
		await say(box, [frame]);
		alive(frame);
	}
	assert.equal(await get(box, "//"), 404);
	alive("GET //");
	assert.equal(await get(box, "/peer/poll?session=x", { "X-GIZMO-Token": "\xe9".repeat(token.length) }), 401);
	alive("an odd HTTP token");
	for (const odd of [{ id: 2, method: 5 }, { id: 2, method: "tool/progress" }, { id: 2, result: { content: [null] } }]) {
		const socket = new WebSocket(`ws://127.0.0.1:${box.port}`);
		await new Promise((resolve) => socket.once("open", resolve));
		socket.send(accepted);
		await new Promise((resolve) => socket.once("message", resolve));
		socket.send(JSON.stringify(odd));
		await new Promise((resolve) => setTimeout(resolve, 100));
		socket.terminate();
		alive(JSON.stringify(odd));
	}
	assert.equal((await window.request("bridge/ping")).result.ok, true);
});

test("a call too large for one frame, but not for the bridge, reaches Studio once, through a shared bridge", { timeout: 30_000 }, async (t) => {
	const { box } = await withBridge(t, { GIZMO_MAX_MESSAGE_MB: "10" });
	const session = startClient(box);
	t.after(() => session.stop());
	const studio = await connectPlugin(box, { onCall: ({ arguments: { code } }) => ({ content: [{ type: "text", text: `got ${code.length}` }] }) });
	await session.initialize();
	const run = (length) => session.execute({ code: `return gizmo.run_luau({ code: "x".repeat(${length}), format: "text" })` });
	const answer = await run(LARGE);
	assert.equal(textOf(answer), `got ${LARGE}`);
	assert.equal(studio.calls.length, 1);
	const tooLarge = await run(LARGE + 2_000_000);
	assert.match(textOf(tooLarge), /It is \d+ MB and Gizmo's bridge takes 10 MB, so nothing was sent to Studio/);
});
