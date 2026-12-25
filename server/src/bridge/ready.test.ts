import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolResult } from "../protocol.js";
import { Playtest } from "./playtest.js";
import { launchNotes, whenReady } from "./ready.js";
import type { Session } from "./session.js";

type Told = { waited: boolean; why?: string };

/** A playtest whose sides answer with these, one after another. */
function playtest(...sides: Told[][]) {
	const running = new Playtest(true, "t");
	const [server, ...clients] = sides.map((told, player) => ({ told, player, role: player === 0 ? "server" : "client" })) as unknown as Session[];
	running.server = server;
	running.clients.push(...clients);
	const asked = async (peer: Session): Promise<ToolResult> => ({ content: [], structuredContent: (peer as unknown as { told: Told[] }).told.shift() ?? { waited: true, why: "asked too often" } });
	return { running, asked };
}

test("every side has to be quiet at the same time", async () => {
	const { running, asked } = playtest([{ waited: true }, { waited: false }, { waited: false }], [{ waited: false }, { waited: true }, { waited: false }]);
	assert.equal(await whenReady(running, {}, "Shop", asked), undefined);
	assert.deepEqual(running.ready, { seconds: 0 });
	assert.deepEqual(launchNotes(running), []);
	assert.deepEqual(launchNotes({ ready: { seconds: 4.2 } }), ["Ready 4.2s after connecting."]);
});

test("a game that never settles is played all the same, and the reply names what kept it", async () => {
	const { running, asked } = playtest([{ waited: false }], [{ waited: true, why: "a frame took 0.4s" }]);
	assert.equal(await whenReady(running, {}, "Shop", asked), undefined);
	assert.deepEqual(running.ready, { seconds: 0, unsettled: "a frame took 0.4s (client 1)" });
	const [files] = launchNotes({ files: { updated: 2, not: ["A", "B", "C", "D", "E", "F", "G"] } }).slice(-1);
	assert.match(files!, /^NOT as its files are now: A, B, C, D, E, F and 1 more\. tart\.open/);
	assert.match(launchNotes(running)[0]!, /^Not quiet 0\.0s after connecting: a frame took 0\.4s \(client 1\)\. ready: false/);
});

test("no side is given longer than the call itself has", async () => {
	const { running } = playtest([], []);
	const given: unknown[] = [];
	const ask = async (_: Session, tool: string, args: Record<string, unknown>): Promise<ToolResult> => (given.push(args.seconds ?? args.timeoutSeconds), { content: [], structuredContent: { waited: false } });
	await whenReady(running, { client: "return true" }, "Shop", ask, Date.now() + 3_000);
	assert.ok(given.length === 2 && given.every((seconds) => Number(seconds) > 2.5 && Number(seconds) <= 3), given.join());
});

test("a file that can't be read is why it isn't ready", async () => {
	const { running, asked } = playtest([{ waited: false }]);
	assert.match((await whenReady(running, { problem: "Can't read it." }, "Shop", asked))!, /^Can't read it\. Fix it, or pass ready: false/);
	assert.equal(running.ready, undefined);
});
