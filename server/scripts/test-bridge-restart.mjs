// A session is proxying to another process's bridge when that bridge goes away. Its next call has to
// wait for a bridge and a Studio, not go into the dead connection.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectPlugin, sandbox, startClient } from "./harness.mjs";

test("a call made just after the bridge went away is answered by the next one", async () => {
	const box = await sandbox();
	const owner = startClient(box);
	await owner.initialize();
	await owner.request("tools/list");
	const session = startClient(box, { env: { GIZMO_CODE_TIMEOUT_MS: "8000" } });
	await session.initialize();
	const onCall = () => ({ structuredContent: { ok: true, value: 7, logs: [] } });
	const call = { code: "return await gizmo.run_luau({ code: 'return 7' })" };
	const textOf = (reply) => reply.content.map((block) => block.text).join("\n");
	try {
		await connectPlugin(box, { onCall });
		assert.match(textOf(await session.execute(call)), /^7/);

		await owner.stop();
		const answer = session.execute(call);
		// Studio's plugin retries a second after it loses the bridge.
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		await connectPlugin(box, { onCall });
		const reply = await answer;
		assert.notEqual(reply.isError, true, textOf(reply));
		assert.match(textOf(reply), /^7/);
	} finally {
		await session.stop();
		box.remove();
	}
});
