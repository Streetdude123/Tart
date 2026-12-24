// Tart's server killed during one playtest after another and not started again until each is over.

import { Bridge } from "./bridge.mjs";
import { COMPARING, preparedBuild } from "./build.mjs";
import { withSink } from "./facts.mjs";
import { sleep } from "./studio.mjs";

const ROUNDS = 8;
/**
 * After the client was offered an address, which its plugin hears of some 0.7 s later. One that dials then finds nobody,
 * and a few of those, each cut short by its test ending, left Studio without HTTP.
 */
const KILL_AFTER_MS = [0, 150, 300];
/** Far more than the few seconds between the plugin's tries. */
const RETURN_MS = 45_000;

export const killedServer = {
	name: "killed-server",
	seconds: 170,
	proves: `HTTP requests still finish after each of ${ROUNDS} playtests that lost Tart's server for good while their client was starting`,
	/** `studio` goes through the original's server, which has to outlive the one that is killed. */
	async run({ studio }) {
		const build = preparedBuild("this");
		const answers = [];
		const value = () => `HTTP after each of ${answers.length} tests: ${answers.join(", ")}`;
		await studio.luau(`workspace:SetAttribute("${COMPARING}", true)`);
		try {
			for (let round = 0; round < ROUNDS; round += 1) {
				const bridge = await Bridge.open(build);
				let starting;
				try {
					if (!(await bridge.tap.until(() => bridge.tap.window(), RETURN_MS))) return { ok: false, value: `${value()}; then the window never came back` };
					starting = studio.start();
					// Whoever awaits it later hears of a failure.
					starting.catch(() => {});
					if (!(await bridge.tap.until(() => bridge.tap.offers >= 2))) return { ok: false, value: `${value()}; then the client was never offered an address` };
					await sleep(KILL_AFTER_MS[round % KILL_AFTER_MS.length]);
				} finally {
					bridge.tap.close();
					await bridge.close();
				}
				// With HTTP gone the original can't reach its test either, and the answer below says why.
				await starting.then(() => studio.stop()).catch(() => studio.cleanUp());
				answers.push(await withSink((url) => studio.probe("http_alive", { args: { url }, timeoutSeconds: 40 })));
				if (answers.at(-1) !== "answered") return { ok: false, value: value() };
			}
			return { ok: true, value: value() };
		} finally {
			await studio.luau(`workspace:SetAttribute("${COMPARING}", nil)`);
		}
	},
};
