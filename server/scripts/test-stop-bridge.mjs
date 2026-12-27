// --stop-bridge has to end the bridge that holds the port, and nothing else.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connectPlugin, sandbox, startClient } from "./harness.mjs";

const entry = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
const stop = async (box) => (await promisify(execFile)(process.execPath, [entry, "--stop-bridge"], { env: box.env })).stdout.trim();

test("stops the bridge while a window is connected, then finds none", async () => {
	const box = await sandbox();
	const bridge = spawn(process.execPath, [entry, "--bridge"], { env: box.env, stdio: "ignore" });
	const exited = new Promise((resolve) => bridge.once("exit", resolve));
	try {
		await connectPlugin(box);
		assert.equal(await stop(box), "The bridge has stopped.");
		assert.equal(await exited, 0);
		assert.equal(await stop(box), "No bridge is running.");
	} finally {
		bridge.kill();
		box.remove();
	}
});

test("a wrong token, a session's own bridge and another program are left running, and it says so", async () => {
	const box = await sandbox();
	const owner = startClient(box);
	const other = createServer((socket) => void socket.on("error", () => {}).end("HTTP/1.1 404 Not Found\r\n\r\n"));
	const elsewhere = await sandbox();
	try {
		await owner.initialize();
		const window = await connectPlugin(box);
		writeFileSync(join(elsewhere.home, "token"), "0".repeat(64));
		await new Promise((resolve) => other.listen(elsewhere.port, "127.0.0.1", resolve));
		const [owned, stranger, notTart] = await Promise.all([box, { env: { ...elsewhere.env, TART_PORT: String(box.port) } }, elsewhere].map(stop));
		assert.match(owned, /didn't stop: the bridge runs inside an agent's session/);
		assert.match(stranger, /didn't stop: invalid token/);
		assert.match(notTart, /^Couldn't reach the bridge: /);
		// It only closes if the bridge is still there to answer.
		await window.close();
	} finally {
		other.close();
		await owner.stop();
		box.remove();
		elsewhere.remove();
	}
});
