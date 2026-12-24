// Studio's process is ended in the middle of a test that reads variables, and the place opened again.

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { FIXTURE_FILE } from "./build.mjs";
import { NOT_HERE, breakMode } from "./crash-questions.mjs";
import { ms, sleep } from "./studio.mjs";

const run = promisify(execFile);
const REOPENED_WITHIN_MS = 90_000;
// Studio saves the mode within 0.2 s, and the note when it likes.
const SAVED_MS = 1_500;

/** The one Studio that has the fixture open. Anyone else's stays out of it. */
async function fixtureStudio() {
	const script = `Get-Process RobloxStudioBeta | Where-Object { $_.MainWindowTitle.StartsWith('${FIXTURE_FILE.replaceAll("'", "''")}') } | ForEach-Object { "$($_.Id)|$($_.Path)" }`;
	const { stdout } = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
	const found = stdout.trim().split(/\r?\n/).filter(Boolean);
	if (found.length !== 1) throw new Error(`${found.length} Studio windows have ${FIXTURE_FILE} in their title, so none was ended`);
	const [id, path] = found[0].split("|");
	return { id: Number(id), path };
}

export const recovery = {
	name: "break-mode-back",
	seconds: 40,
	proves: "when Studio's process ends in a test with variables: true, the plugin sets break on errors back to never the next time it loads",
	async run({ studio, build, tell }) {
		if ((await breakMode(build)) !== "never") return { skip: NOT_HERE };
		const { id, path } = await fixtureStudio();
		await studio.start({ variables: true });
		await sleep(SAVED_MS);
		process.kill(id);
		const reopenedAt = performance.now();
		await sleep(SAVED_MS);
		const left = await breakMode(build);
		spawn(path, [FIXTURE_FILE], { detached: true, stdio: "ignore" }).unref();
		while (!(await studio.luau("return true").catch(() => false))) {
			if (performance.now() - reopenedAt > REOPENED_WITHIN_MS) throw new Error("the fixture never came back; open it, and set Studio's break on errors to never yourself");
			await sleep(500);
		}
		studio.mayBeRunning = false;
		await sleep(SAVED_MS);
		const now = await breakMode(build);
		tell(`Studio was ended and opened again, as process ${(await fixtureStudio()).id}`);
		return { ok: left === "other" && now === "never", value: `saved as ${left} when it died${left === "other" ? "" : " (so this proves nothing)"}, ${now} once it was back after ${ms(performance.now() - reopenedAt)}` };
	},
};
