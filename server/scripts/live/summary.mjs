// How long a run should take, and what it says at its end.

/** What no script can do: Studio has no way for a plugin to reload itself, and this never touches the installed plugins. */
export const BY_HAND = [
	"plugin reload during a call: start a 10 s run_luau in edit, save the plugin file again, and see that the call is answered once or says it may have run",
	"plugin reload during a playtest: start one, save the plugin file again, and see that run_luau reaches the server and client 1 again",
	"plugin reload after a crash inside try_scripts: end Studio's process between its start and the first link, reopen the place, and see the original Source back",
	"undo around a Rojo sync while a call waits, and after apply_fix: both need a synced project",
	"hand-started: --only hand-started, then press Play when it asks",
];

/**
 * Seconds, from what was measured in Studio 0.751: a solo test's client links 2.4 s after the start and its plugin runs
 * about 1 s later; a second client links after 17.1 s; the last link is gone 0.9 s after EndTest; a call takes 1 to 2 frames.
 */
const SOLO_START = 4;
const TWO_START = 18.5;
const STOP = 1.5;
const OPENING = { edit: 0, solo: SOLO_START, tools: 0, two: TWO_START, errors: 0, "server-off": 0, undo: 0, "by-hand": 0, recovery: SOLO_START, killed: 0 };
/** For checks that don't say it themselves, and aren't over in under a second. */
const TAKES = {
	"facts-edit": 3,
	"cancel-story": 2,
	"settle-in-test": 9,
	timeout: 2,
	"cancel-plugin-vm": 2,
	"cancel-game-vm": 2,
	"big-string": 1,
	"text-sizes": 6,
	"player-view": 1.5,
	"custom-camera": 3,
	"camera-back": 2,
	"facts-solo": 4,
	"remote-functions": SOLO_START + STOP,
	"profile-counts": 4,
	"candidate-swap": SOLO_START + STOP,
	"two-stop": STOP + 3,
	"hand-started": 30,
};
const QUICK = 0.3;
const CYCLING = new Set(["stop-is-true", "boot-order-server", "boot-order-client"]);

export function estimate({ name, checks }, starts) {
	const cycles = checks.some((check) => CYCLING.has(check.name)) ? starts * (SOLO_START + STOP) : 0;
	return checks.reduce((total, check) => total + (check.seconds ?? TAKES[check.name] ?? QUICK), OPENING[name] + cycles + STOP);
}

export const spoken = (seconds) => (seconds < 90 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`);

export class Summary {
	#results = [];
	#phases = [];

	add(status, name, value) {
		this.#results.push({ status, name, value: String(value).replaceAll("\n", " ") });
	}

	phase(name, seconds, expected) {
		this.#phases.push({ name, seconds, expected });
	}

	#with(status) {
		return this.#results.filter((result) => result.status === status);
	}

	get failed() {
		return this.#with("FAIL").length;
	}

	print(say, pictures) {
		const [passed, failed, skipped] = ["pass", "FAIL", "skip"].map((status) => this.#with(status));
		say("\n===== summary =====");
		for (const [title, results] of [["failed", failed], ["skipped", skipped]]) {
			if (results.length > 0) say(`${title}:`);
			for (const { name, value } of results) say(`      ${name}: ${value}`);
		}
		say("by hand, not part of this run:");
		for (const line of BY_HAND) say(`      ${line}`);
		say("time:");
		for (const { name, seconds, expected } of this.#phases) say(`      ${name} ${spoken(seconds)} (${spoken(expected)} expected)`);
		say(`      in all ${spoken(this.#phases.reduce((total, { seconds }) => total + seconds, 0))}`);
		say(`pictures, if any were taken: ${pictures}`);
		say(`\n${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
	}
}
