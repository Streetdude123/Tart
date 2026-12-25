// How long a run should take, and what it says at its end.

/** What a run leaves to a person: a Studio that is open doesn't reliably load a changed plugin file again. */
export const BY_HAND = [
	"plugin reload during a call: start a 10 s run_luau in edit, save the plugin file again, and see that the call is answered once or says it may have run",
	"plugin reload during a playtest: start one, save the plugin file again, and see that run_luau reaches the server and client 1 again",
	"plugin reload after a crash while a playtest with changed scripts starts: end Studio's process between its start and the first link, reopen the place, and see the original Source back",
	"undo around a Rojo sync while a call waits, and after apply_fix: both need a synced project",
	"hand-started: --only hand-started, then press Play when it asks",
];

/** Seconds: a solo test's client links 2.4 s after the start and its plugin runs about 1 s later; a second client links after 17.1 s. */
const SOLO_START = 4;
const TWO_START = 18.5;
const OPENING = { solo: SOLO_START, two: TWO_START };
/** For checks that don't say it themselves, and aren't over in under a second. */
const TAKES = {
	"settle-in-test": 3,
	"cancel-plugin-vm": 3.5,
	"cancel-game-vm": 3.5,
	"edit-view": 2.5,
	"player-view": 1.5,
	"facts-solo": 3,
	"profile-counts": 3,
	"two-stop": 2,
	"two-views": 2,
	"hand-started": 30,
};
const QUICK = 0.3;

/** `run` says how the run was asked for: { starts, all, wants }. */
export function estimate({ name, checks }, run) {
	const seconds = (check) => (typeof check.seconds === "function" ? check.seconds(run) : check.seconds) ?? TAKES[check.name] ?? QUICK;
	return checks.reduce((total, check) => total + seconds(check), OPENING[name] ?? 0);
}

export const spoken = (seconds) => (seconds < 90 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`);

export class Summary {
	#results = [];
	#phases = [];
	#times = [];

	add(status, name, value) {
		this.#results.push({ status, name, value: String(value).replaceAll("\n", " ") });
	}

	time(name, seconds) {
		this.#times.push({ name, seconds });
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

	/** `seconds` is how long all of it took, which is less than its phases together when they ran side by side. */
	print(say, pictures, seconds) {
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
		say(`      in all ${spoken(this.#phases.reduce((total, { seconds }) => total + seconds, 0))}, done in ${spoken(seconds)}`);
		say(`slowest: ${this.#times.toSorted((a, b) => b.seconds - a.seconds).slice(0, 10).map(({ name, seconds }) => `${name} ${seconds.toFixed(1)} s`).join(", ")}`);
		say(`pictures, if any were taken: ${pictures}`);
		say(`\n${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
	}
}
