// Studio's process is ended in the middle of a test that reads variables, and the place opened again.

import { FIXTURE_FILE } from "./build.mjs";
import { NOT_HERE, breakMode } from "./crash-questions.mjs";
import { ms, sleep } from "./studio.mjs";

const REOPENED_WITHIN_MS = 90_000;
// Studio saves the mode within 0.2 s.
const SAVED_MS = 1_500;

export const recovery = {
	name: "break-mode-back",
	seconds: 16,
	proves: "when Studio's process ends in a test with variables: true, break on errors is back to never the next time the place connects",
	async run({ studio, build, window }) {
		if ((await breakMode(build)) !== "never") return { skip: NOT_HERE };
		await studio.start({ variables: true });
		await sleep(SAVED_MS);
		if ((await window.end()) === 0) throw new Error(`no Studio window has ${FIXTURE_FILE} in its title, so none was ended`);
		const reopenedAt = performance.now();
		await sleep(SAVED_MS);
		const left = await breakMode(build);
		await window.open();
		await studio.find(REOPENED_WITHIN_MS).catch((err) => {
			throw new Error(`${err.message}; open it, and see that Studio's break on errors is never`);
		});
		studio.mayBeRunning = false;
		await sleep(SAVED_MS);
		const now = await breakMode(build);
		return { ok: left === "other" && now === "never", value: `saved as ${left} when it died${left === "other" ? "" : " (so this proves nothing)"}, ${now} once it was back after ${ms(performance.now() - reopenedAt)}` };
	},
};
