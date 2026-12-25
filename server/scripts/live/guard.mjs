// Puts a run's windows away when it ended before it could. Ctrl+C under `mise run` is such an end:
// rokit's mise dies at once and takes every process below it along, so fixture-window.mjs has Windows start this one.

import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { FixtureWindows, LOCK_PORT, isBreakModeLeft, untilPutBack } from "./fixture-window.mjs";
import { preparedBuild } from "./build.mjs";
import { Studio, firstLine } from "./studio.mjs";

const CONNECTED_WITHIN_MS = 60_000;

/** Leaves nothing behind, Studio's own break mode included. */
export async function putAway(windows, say) {
	await windows.end();
	for (const window of windows.all.filter(({ home }) => isBreakModeLeft(home))) {
		say("opening the fixture once more, to put Studio's break on errors back");
		const studio = new Studio(preparedBuild("this", window.number));
		try {
			await window.open();
			await studio.connect(CONNECTED_WITHIN_MS);
			await untilPutBack(window.home);
		} catch (err) {
			say(`${firstLine(err.message)}; the next run tries again`);
		} finally {
			await studio.close();
			await windows.end();
		}
	}
	windows.forget();
}

async function guard(run, recordFile) {
	// A run that is killed resets it, which is an end as good as any.
	await new Promise((resolve) => connect(LOCK_PORT, "127.0.0.1").on("error", () => {}).once("close", resolve).resume());
	const windows = new FixtureWindows();
	await windows.claim(recordFile);
	if (windows.adopt(run)) await putAway(windows, () => {});
	process.exit();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await guard(...process.argv.slice(2));
