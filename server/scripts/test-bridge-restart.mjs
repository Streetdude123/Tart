// A session is proxying to another process's bridge when that bridge goes away. Studio's plugin stays, and comes back to
// the next bridge as the window it was.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectPlugin, sandbox, startClient } from "./harness.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (reply) => reply.content.map((block) => block.text).join("\n");
const ok = (code) => ({ content: [{ type: "text", text: `ended ${code}` }] });
const run = (code) => ({ code: `return gizmo.run_luau({ code: ${JSON.stringify(code)}, format: "text" })` });

async function withOwnerAndSession(t, plugin = {}) {
	const box = await sandbox();
	const owner = startClient(box);
	const session = startClient(box, { env: { GIZMO_CODE_TIMEOUT_MS: "8000" } });
	t.after(async () => {
		await Promise.all([owner.stop(), session.stop()]);
		box.remove();
	});
	await owner.initialize();
	await owner.request("tools/list");
	await session.initialize();
	const studio = await connectPlugin(box, {
		onCall: ({ arguments: { code } }) => ok(code),
		...plugin,
	});
	assert.equal(textOf(await session.execute(run("0"))), "ended 0");
	studio.calls.length = 0;
	return { owner, session, studio };
}

test("a call made just after the bridge went away is answered by the next one", async (t) => {
	const { owner, session, studio } = await withOwnerAndSession(t);
	await owner.stop();
	const answer = session.execute(run("next"));
	await studio.back();
	assert.equal(textOf(await answer), "ended next");
	assert.equal(studio.calls.length, 1);
});

test("a call that was running when the bridge went away runs once, and its answer comes through the next one", async (t) => {
	const ends = {};
	const onCall = ({ arguments: { code } }) =>
		new Promise((resolve) => {
			const end = () => resolve(ok(code));
			if (code === "0") end();
			else ends[code] = end;
		});
	const { owner, session, studio } = await withOwnerAndSession(t, { onCall });
	const answers = [session.execute(run("while away")), session.execute(run("once back"))];
	while (studio.calls.length < 2) await wait(5);
	await owner.stop();
	ends["while away"]();
	await studio.back(3_000);
	ends["once back"]();
	assert.deepEqual((await Promise.all(answers)).map(textOf), ["ended while away", "ended once back"]);
	assert.equal(studio.calls.length, 2);
});

test("a plugin that can't say what became of its calls isn't sent one twice", async (t) => {
	const onCall = ({ arguments: { code } }) => (code === "0" ? ok("0") : new Promise(() => {}));
	const { owner, session, studio } = await withOwnerAndSession(t, { onCall, remembersCalls: false });
	const answer = session.execute(run("for ever"));
	while (studio.calls.length < 1) await wait(5);
	await owner.stop();
	await studio.back();
	assert.match(textOf(await answer), /may or may not have run/);
	assert.equal(studio.calls.length, 1);
});
