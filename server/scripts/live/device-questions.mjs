// Whether one capture shows a running game on several devices, and leaves Studio on the one it had.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { measurePicture } from "./pictures.mjs";
import { IN_PLUGIN_VM, client, ms, sleep } from "./studio.mjs";

const PLAYER = client(1);
const DEVICES = ["desktop", "phone", "phone portrait", "tablet"];
const HUD_PIXELS = 240 * 120;
const TILE_PIXELS = (1568 * 1568 * 9) / 64;
// Studio draws a phone smaller than its view, which leaves 0.64 with all four and at most 0.52 with one missing.
const SHOWN_ON_ALL = 0.57;
const RESTORED_WITHIN_MS = 5_000;

const deviceNow = (studio) => studio.luau('return game:GetService("StudioDeviceSimulatorService"):GetDeviceAsync()', IN_PLUGIN_VM);
const viewNow = (studio) => studio.luau("local v = workspace.CurrentCamera.ViewportSize return `{v.X}x{v.Y}`", { ...PLAYER, ...IN_PLUGIN_VM });

/** For run.mjs. */
export const deviceChecks = [
	{
		name: "devices",
		seconds: 6,
		proves: "one capture shows the player's view, HUD included, on four devices, and the next call finds the view as it was",
		async run({ studio, out }) {
			if (!studio.mayBeRunning) await studio.start();
			const [device, view] = [await deviceNow(studio), await viewNow(studio)];
			const startedAt = performance.now();
			const { text, images } = await studio.raw(`return await studio.capture_view({ devices: ${JSON.stringify(DEVICES)} });`);
			const took = performance.now() - startedAt;
			const isBack = (await viewNow(studio)) === view && (await deviceNow(studio)) === device;
			if (images.length !== 1) return { ok: false, value: `${images.length} pictures came back: ${text}` };
			const path = join(out, "devices.jpg");
			writeFileSync(path, images[0]);
			const sizes = [...text.split("\n")[0].matchAll(/(\d+)x(\d+)/g)].map(([, width, height]) => [Number(width), Number(height)]);
			const shown = await measurePicture(path);
			const hud = sizes.reduce((sum, [width, height]) => sum + HUD_PIXELS * Math.min(1, TILE_PIXELS / (width * height)), 0);
			const share = shown && (shown.hud * shown.width * shown.height) / hud;
			const isRight = sizes.length === DEVICES.length && sizes[1][0] > sizes[1][1] && sizes[2][0] < sizes[2][1];
			return {
				ok: isBack && isRight && (share === undefined || (share > SHOWN_ON_ALL && share < 1.1)),
				value: `${text.split("\n")[0]} ${share === undefined ? "HUD not measured" : `${Math.round(share * 100)}% of the HUD expected`}, ${shown?.width}x${shown?.height} in ${ms(took)}, view ${isBack ? "back" : "NOT BACK"}: ${path}`,
			};
		},
	},
	{
		name: "devices-test-ends",
		seconds: 6,
		proves: "a test that ends in the middle of such a capture leaves the edit session on the device it had",
		async run({ studio }) {
			if (!studio.mayBeRunning) await studio.start();
			const [device, view] = [await deviceNow(studio), await viewNow(studio)];
			const capture = studio.tool("capture_view", { devices: ["phone", "tablet", "phone portrait", "tablet portrait", "phone", "tablet"] }).then(() => "finished", () => "cut short");
			for (const until = performance.now() + 5_000; performance.now() < until && (await viewNow(studio)) === view; ) await sleep(20);
			await studio.stop();
			const ended = await capture;
			const stoppedAt = performance.now();
			let now = await deviceNow(studio);
			while (now !== device && performance.now() - stoppedAt < RESTORED_WITHIN_MS) {
				await sleep(50);
				now = await deviceNow(studio);
			}
			return { ok: now === device && ended === "cut short", value: `the capture was ${ended}; ${device} before, ${now} ${ms(performance.now() - stoppedAt)} after the test` };
		},
	},
];
