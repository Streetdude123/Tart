import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { connectPlugin, sandbox, startClient, textOf } from "./harness.mjs";

test("each agent runs Luau from its own folder, through a bridge that another one started", async (t) => {
	const box = await sandbox();
	const folders = ["first", "second"].map((name) => {
		const cwd = join(box.home, name);
		mkdirSync(cwd);
		writeFileSync(join(cwd, "Kit.luau"), `local from = "${name}"\nreturn from`);
		return cwd;
	});
	const [first, second] = folders.map((cwd) => startClient(box, { cwd }));
	t.after(async () => {
		await Promise.all([first.stop(), second.stop()]);
		box.remove();
	});
	await first.initialize();
	const studio = await connectPlugin(box, { placeName: "Shop" });
	await second.initialize();
	const lastCode = () => studio.calls.at(-1).arguments.code;

	for (const [client, name] of [[first, "first"], [second, "second"]]) {
		const reply = await client.execute({ luau: "@Kit.luau" });
		assert.ok(!reply.isError, textOf(reply));
		assert.equal(lastCode(), `--[[@Kit.luau]]local from = "${name}"\nreturn from`);
	}
	await second.execute({ edits: [{ old: '"second"', new: '"edited"' }] });
	assert.equal(lastCode(), '--[[@Kit.luau (edited)]]local from = "edited"\nreturn from');
	await second.execute({ luau: { kit: "@Kit.luau" }, code: 'await tart.run_luau({ code: luau.kit }); await tart.run_luau({ code: "@Kit.luau" }); await tart.define({ name: "Kit", source: "@Kit.luau" });' });
	assert.deepEqual(studio.calls.slice(-3, -1).map((call) => call.arguments.code), Array(2).fill('--[[@Kit.luau]]local from = "second"\nreturn from'));
	assert.equal(studio.libs.get("Kit"), '--[[@Kit.luau]]local from = "second"\nreturn from');

	await second.execute({ luau: "@native function f() end\nreturn f()" });
	assert.equal(lastCode(), "@native function f() end\nreturn f()");
	const refused = await second.execute({ code: 'return await tart.run_luau({ code: "@../first/Kit.luau" });' });
	assert.ok(refused.isError);
	assert.match(textOf(refused), /outside that folder.*\.luau or \.lua file of up to 4 MB inside/);
});
