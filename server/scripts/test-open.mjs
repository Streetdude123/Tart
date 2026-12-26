// tart.open and close: which windows are opened, which are never closed, and what a script gets of them.

import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

const { PLUGIN, isWindows, js, records, titleOf, withStudio } = await import("./fake-studio.mjs");
const { connectPlugin, serveHere, textOf, until, wait } = await import("./harness.mjs");
const { WAITING_FOR_ITS_TURN } = await import("../dist/studio/starts.js");
const { findPlace } = await import("../dist/studio/place-files.js");
const { config } = await import("../dist/config.js");

describe("tart.open", { skip: !isWindows }, () => {
	test("gives the place itself, which has every tool and close(), and prints as what reaches it later", async (t) => {
		const { fake, place, run, execute } = await withStudio(t);
		const file = place("Shop.rbxl");
		assert.match(await run(`const game = await tart.open(${js(file)}); const said = await game.get_tree({}); return [game, String(game), JSON.stringify({ game }), said];`), /^\[console\]\ntart\.open: Shop_rbxl_\w{4} is open, and tart\.\* goes to it now; close\(\) it when you are done.*\n\n\[<tart\.place\("(Shop_rbxl_\w{4})"\)>,\s*"\1",\s*"\{\\"game\\":\\"\1\\"\}",\s*"from \d+"/);
		assert.deepEqual(fake.opens, [file]);
		const [handle] = JSON.parse(await run("return tart.places()"));
		assert.deepEqual(JSON.parse(await run(`const keys = Object.keys(tart.place(${js(handle)})); return ["close", "run_luau", "define"].map((name) => keys.includes(name));`)), [true, true, true]);
		assert.match(await run("return tart.status()"), new RegExp(`^connected: ${handle}, opened by Tart from ${file.replaceAll(/[\\.]/g, "\\$&")}\nopened by this chat: ${handle}$`));
		assert.match(textOf(await execute({ code: `return tart.place(${js(handle)}).close()` })), /closed Shop\.rbxl/);
		assert.deepEqual([fake.processes, records(), existsSync(`${file}.lock`), existsSync(file)], [[], [], false, true]);
		assert.match(await run("return tart.close()"), /This chat opened no window/);
	});

	test("tart.* goes to the window its chat opened, whatever else is open, and to no other when that is gone", async (t) => {
		const { fake, place, run } = await withStudio(t);
		const [theirs, mine, second] = ["Theirs.rbxl", "Mine.rbxl", "Second.rbxl"].map((name) => place(name));
		await fake.plug(fake.run(theirs));
		const opened = await run(`const game = await tart.open(${js(mine)}); return (await tart.get_tree({})).text`);
		const [, name] = /tart\.open: (Mine_rbxl_\w{4}) is open/.exec(opened) ?? assert.fail(opened);
		assert.match(opened, new RegExp(`from ${fake.processes[1].id}$`));
		assert.equal(await run("return (await tart.get_tree({})).text"), `from ${fake.processes[1].id}\n\nran in ${name}, the window this chat opened`);

		writeFileSync(mine, "newer");
		const again = await run(`await tart.open(${js(mine)})`);
		assert.doesNotMatch(again, new RegExp(name));
		assert.match(await run("return (await tart.get_tree({})).text"), new RegExp(`^from ${fake.processes.at(-1).id}\n`));

		assert.match(await run(`await tart.open(${js(second)}); return (await tart.get_tree({})).text`), new RegExp(`this chat has other windows open, so call it by name[^]*from ${fake.processes.at(-1).id}$`));
		assert.match(await run("await tart.get_tree({})"), /This chat opened several places: Mine_rbxl_\w+, Second_rbxl_\w+\. Use tart\.place\("Mine_/);
		await run('await tart.close((await tart.places()).find((one) => one.startsWith("Second")))');
		assert.match(await run("return (await tart.get_tree({})).text"), /the window this chat opened/);

		await fake.processes.at(-1).window.close();
		assert.match(await run("await tart.get_tree({})"), /^Error: Mine_rbxl_\w+, the window this chat opened, is gone\. Open its file again, or name another: tart\.place\("Theirs_/);
		await run(`await tart.open(${js(second)}); await tart.close()`);
		assert.equal(await run("return (await tart.get_tree({})).text"), `from ${fake.processes[0].id}`);
	});

	test("a file that is open stays whose it was, and two that ask for one file share a window", async (t) => {
		const { fake, place, run } = await withStudio(t);
		const theirs = place("Theirs.rbxl");
		await fake.plug(fake.run(theirs));
		assert.match(await run(`const game = await tart.open(${js(theirs)}); return game.close()`), /somebody else had it open[\s\S]*Tart didn't open this window/);
		assert.deepEqual([fake.opens, fake.ended], [[], []]);
		const file = place("Mine.rbxl");
		const both = await run(`const [a, b] = await Promise.all([tart.open(${js(file)}), tart.open(${js(file)})]); return String(a) === String(b);`);
		assert.match(both, /true/);
		assert.deepEqual(fake.opens, [file]);
	});

	test("a file that was rebuilt gets a new window, under the same rules as closing the old one", async (t) => {
		const { fake, place, run } = await withStudio(t);
		const file = place("Test.rbxl");
		const open = (options = "") => run(`return tart.open(${js(file)}${options})`);
		await open();
		writeFileSync(file, "newer");
		fake.hands = 'the step "Move Door" in its undo history';
		assert.match(await open(), /^Error: .*without what the file holds now.*couldn't be closed.*Move Door/s);
		fake.hands = false;
		assert.deepEqual([fake.opens.length, fake.ended], [1, []]);
		assert.match(await open(), /the file had changed, so the window it was open in was closed/);
		assert.deepEqual([fake.opens.length, fake.ended.length, readFileSync(file, "utf8")], [2, 1, "newer"]);
		assert.match(await open(), /open already/);

		writeFileSync(file, "newest");
		fake.hands = 'the step "Move Door" in its undo history';
		assert.match(await open(", { discard: true }"), /the file had changed/);
	});

	test("only the window that Tart opened, still showing its file, is ever closed", async (t) => {
		const { fake, place, run } = await withStudio(t);
		const file = place("Game.rbxl");
		await run(`await tart.open(${js(file)})`);
		const [mine] = fake.processes;
		const close = () => run("return tart.place((await tart.places())[0]).close({ discard: true })");

		// The process number went to another Studio since.
		mine.started += 60_000;
		assert.match(await close(), /is gone, and this is another one/);
		mine.started -= 60_000;

		// The person opened another place in the same window.
		mine.title = titleOf("C:\\games\\Burritos.rbxl");
		assert.match(await close(), /shows C:\\games\\Burritos\.rbxl - Roblox Studio by now/);
		mine.title = titleOf(file);

		writeFileSync(`${file}.lock`, "17\nRobloxStudioBeta\n");
		assert.match(await close(), /by now, and not/);
		writeFileSync(`${file}.lock`, `${mine.id}\nRobloxStudioBeta\n`);

		// Nobody can say whose connection it is.
		const ports = fake.ports;
		fake.ports = new Map();
		await mine.window.drop().then(({ back }) => back);
		assert.match(await close(), /Tart didn't open this window/);
		assert.deepEqual(fake.ended, []);
		fake.ports = ports.set(mine.window.localPort(), mine.id);
		assert.match(await close(), /closed Game\.rbxl/);
	});

	test("what somebody else did in the window keeps it open unless the agent says to discard it", async (t) => {
		const { fake, place, run } = await withStudio(t);
		const file = place("Edited.rbxl");
		await run(`await tart.open(${js(file)})`);
		const close = (options = "") => run(`return tart.place((await tart.places())[0]).close(${options})`);
		fake.hands = 'the step "Move Door" in its undo history';
		assert.match(await close(), /Move Door.*ask the user first/);
		fake.hands = undefined;
		assert.match(await close(), /didn't answer whether/);
		fake.hands = false;
		const theirs = await fake.processes[0].window.playtest({ role: "server", onCall: ({ arguments: { action } }) => void (action === "stop" && setTimeout(() => theirs.close())) });
		assert.match(await close(), /Somebody is playtesting in it/);
		assert.deepEqual(fake.ended, []);
		assert.match(await close("{ discard: true }"), /closed Edited\.rbxl/);
	});

	test("another bridge still knows which windows are Tart's", async (t) => {
		const { fake, place, run, serve, bridge } = await withStudio(t);
		const file = place("Kept.rbxl");
		await run(`await tart.open(${js(file)})`);
		for (const client of bridge.clients) client.terminate();
		const next = await serve();
		assert.match(await next.run("return tart.status()"), /opened by Tart, not connected: .*Kept\.rbxl/);
		await fake.plug(fake.processes[0]);
		assert.match(await next.run("return tart.place((await tart.places())[0]).close()"), /closed Kept\.rbxl/);
		assert.deepEqual(records(), []);
	});

	test("status says when nobody is left who asked for a window", async (t) => {
		const { fake, place, service, run } = await withStudio(t);
		const file = place("Left.rbxl");
		const isAlive = fake.machine.isAlive;
		const running = new Set([11, 12]);
		fake.machine.isAlive = (id) => running.has(id) || isAlive(id);
		for (const process of [11, 12]) await service.call("open", { file }, undefined, undefined, { id: `call-${process}`, again: false, process });
		running.delete(12);
		assert.doesNotMatch(await run("return tart.status()"), /is gone/);
		running.delete(11);
		assert.match(await run("return tart.status()"), /Left\.rbxl; the chat that asked for it is gone/);
		assert.deepEqual(fake.ended, []);
	});

	test("one that doesn't connect says why, and is found again by the next open", async (t) => {
		const { fake, place, run } = await withStudio(t);
		const file = place("Slow.rbxl");
		const open = () => run(`return tart.open(${js(file)})`);
		fake.connects = false;
		fake.machine.connectWithinMs = 400;
		assert.match(await open(), /didn't connect within .*press Connect in its Tart panel/);
		rmSync(PLUGIN);
		assert.match(await open(), /plugin isn't in .*Ask the user to install it/);
		writeFileSync(PLUGIN, "");
		fake.trouble = "signed out";
		assert.match(await open(), /signed out: sign in to Studio once/);
		fake.trouble = undefined;
		await fake.plug(fake.processes[0]);
		assert.match(await open(), /tart\.place\("Slow_rbxl_/);
		assert.equal(fake.opens.length, 1);
		fake.connects = false;
		const gone = place("Gone.rbxl");
		setTimeout(() => (fake.processes = fake.processes.filter(({ file }) => file !== gone)), 60);
		assert.match(await run(`return tart.open(${js(gone)})`), /Gone\.rbxl closed/);
	});

	test("takes files of this computer that Studio opens, and nothing else", async (t) => {
		const { folder, place, run, fake } = await withStudio(t);
		place("notes.txt");
		for (const [asked, said] of [["\\\\server\\share\\a.rbxl", /on the network/], [join(folder, "none.rbxl"), /There is no /], [join(folder, "notes.txt"), /neither/], [folder, /no default\.project\.json/], ["", /takes a \.rbxl/]]) {
			assert.match(await run(`return tart.open(${js(asked)})`), said);
		}
		assert.deepEqual(fake.opens, []);
		place("Here.rbxl");
		assert.equal((await findPlace("./Here.rbxl", folder)).file, join(folder, "Here.rbxl"));
	});
});

describe("a playtest with several players", () => {
	/** Asks for one in a window of its own. `id` is set once it may start. */
	async function windowOf(box, placeName, onCall) {
		const window = await connectPlugin(box, { placeName, onCall });
		const start = (params = {}, call) => {
			const reply = window.request("test/start", { players: 2, ...params }, call);
			const asked = { cancel: reply.cancel, answer: reply.then(({ result, error }) => (error ? error.message : (asked.id = result.id))) };
			return asked;
		};
		const arrive = async (test, ...players) => {
			await window.playtest({ role: "server", test });
			for (const player of players) await window.playtest({ role: "client", player, test });
		};
		return { ...window, start, arrive, end: (id) => window.request("test/ended", { id }) };
	}

	test("starts only when no other Studio is starting, and nothing starts until all of it is up", { skip: !isWindows }, async (t) => {
		const { fake, place, run } = await withStudio(t);
		const [one, two, solo] = await Promise.all(["One", "Two", "Solo"].map((name) => windowOf(fake.box, name)));
		const first = one.start();
		await first.answer;
		const second = two.start();
		const opening = run(`return tart.open(${js(place("Shop.rbxl"))})`);
		await solo.start({ players: 1 }).answer;
		await one.arrive(first.id, 1);
		await wait(50);
		assert.deepEqual([second.id, fake.opens], [undefined, []]);

		fake.connects = false;
		await one.playtest({ role: "client", player: 2, test: first.id });
		await second.answer;
		assert.deepEqual(fake.opens, []);
		await two.arrive(second.id, 1, 2);
		await until(() => fake.opens.length === 1);

		await one.end(first.id);
		const third = (await windowOf(fake.box, "Three")).start();
		await wait(50);
		assert.equal(third.id, undefined);
		await fake.plug(fake.processes[0]);
		assert.match(await opening, /tart\.place\("Shop_rbxl_/);
		await third.answer;
		assert.ok(third.id);
	});

	test("gives its turn back however it ends, and one that nobody waits for any more never takes it", async (t) => {
		const { box, registry } = await serveHere(t);
		let next;
		const one = await windowOf(box, "One");
		const two = await windowOf(box, "Two", async ({ id }) => void (await (next = two.start({}, id)).answer));
		const first = one.start();
		await first.answer;
		assert.match(await one.start().answer, /already running/);

		const cancelled = two.start();
		await wait(20);
		cancelled.cancel();
		assert.match(await cancelled.answer, /another was still starting/);
		assert.match(await two.start({ remainingMs: 1_050 }).answer, /another was still starting/);
		const lost = await windowOf(box, "Lost");
		lost.start();
		await lost.close();

		const told = [];
		const called = registry.all().find(({ sessionId }) => sessionId === two.sessionId).call("playtest", {}, ({ message }) => told.push(message));
		await until(() => told.length > 0);
		assert.deepEqual([told, next.id], [[WAITING_FOR_ITS_TURN], undefined]);

		await one.end(first.id);
		await called;
		assert.ok(next.id, "a start that was called off kept the turn");
		const last = one.start();
		await wait(20);
		assert.equal(last.id, undefined);
		// Two's own window closes with its test halfway up, and doesn't come back.
		const { returnMs } = config;
		config.returnMs = 50;
		t.after(() => (config.returnMs = returnMs));
		await two.close();
		await last.answer;
		assert.ok(last.id);
	});
});
