// A session is proxying to another process's bridge when that bridge goes away. Studio's plugin stays, and comes back to
// the next bridge as the window it was.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectPlugin, sandbox, startClient, textOf, wait } from "./harness.mjs";

const ok = (code) => ({ content: [{ type: "text", text: `ended ${code}` }] });
const run = (code) => ({ code: `return tart.run_luau({ code: ${JSON.stringify(code)}, format: "text" })` });

async function withOwnerAndSession(t, plugin = {}) {
	const box = await sandbox();
	const owner = startClient(box);
	const session = startClient(box, { env: { TART_CODE_TIMEOUT_MS: "8000" } });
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

test("calls running when the bridge goes away run once and are answered through the next one, as is one made just after", async (t) => {
	const ends = {};
	const onCall = ({ arguments: { code } }) =>
		new Promise((resolve) => {
			const end = () => resolve(ok(code));
			if (code === "0" || code === "just after") end();
			else ends[code] = end;
		});
	const { owner, session, studio } = await withOwnerAndSession(t, { onCall });
	const answers = [session.execute(run("while away")), session.execute(run("once back"))];
	while (studio.calls.length < 2) await wait(5);
	await owner.stop();
	answers.push(session.execute(run("just after")));
	ends["while away"]();
	await studio.back();
	ends["once back"]();
	assert.deepEqual((await Promise.all(answers)).map(textOf), ["ended while away", "ended once back", "ended just after"]);
	assert.equal(studio.calls.length, 3);
});
