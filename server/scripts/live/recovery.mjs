// Studio's process is ended in the middle of a test that borrows its settings, and the place opened again.

import { savedLag } from "./condition-questions.mjs";
import { NOT_HERE, breakMode } from "./crash-questions.mjs";
import { ms, sleep } from "./studio.mjs";

const REOPENED_WITHIN_MS = 90_000;
// Studio saves the mode within 0.2 s, and lag within 1.2.
const SAVED_MS = 2_000;
const LAG = 60;

export const recovery = {
	name: "settings-back",
	seconds: 16,
	proves: "when Studio's process ends in a test with variables and lag, break on errors is back to never and the lag gone the next time the place connects",
	async run({ studio, build, window }) {
		if ((await breakMode(build)) !== "never") return { skip: NOT_HERE };
		const lagBefore = savedLag();
		await studio.start({ variables: true, lag: LAG });
		await sleep(SAVED_MS);
		if ((await window.end()) === 0) throw new Error(`no Studio window has ${window.file} in its title, so none was ended`);
		const reopenedAt = performance.now();
		const [left, lagLeft] = [await breakMode(build), savedLag()];
		await window.arrive(() => studio.find(Infinity), { withinMs: REOPENED_WITHIN_MS }).catch((err) => {
			throw new Error(`${err.message}; open it, and see that Studio's break on errors is never and its network has no delay`);
		});
		studio.mayBeRunning = false;
		await sleep(SAVED_MS);
		const [now, lagNow] = [await breakMode(build), savedLag()];
		return { ok: left === "other" && now === "never" && lagLeft === LAG && lagNow === lagBefore, value: `lag saved as ${lagLeft} when it died, then ${lagNow}; break mode saved as ${left} when it died${left === "other" ? "" : " (so this proves nothing)"}, ${now} once it was back after ${ms(performance.now() - reopenedAt)}` };
	},
};
