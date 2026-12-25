// How the phases of a run are shared out: every window takes the longest one left, whenever it is done with its last.

import { cpus, freemem } from "node:os";
import { MOST_WINDOWS } from "./build.mjs";

/** From one window's opening to its plugin's connection, and only then does the next one open. */
const OPENS_SECONDS = 8;

export class Work {
	#secondsOf;
	#aloneIsRunning = false;

	/** `secondsOf` gives how long a phase should take. */
	constructor(phases, secondsOf) {
		this.left = [...phases];
		this.#secondsOf = secondsOf;
	}

	/** The phase a window should run now, or undefined: what has to wait goes to the window it waits for. */
	get next() {
		return this.left.filter(({ alone }) => !(alone && this.#aloneIsRunning)).toSorted((a, b) => this.#secondsOf(b) - this.#secondsOf(a))[0];
	}

	take() {
		const { next } = this;
		this.left = this.left.filter((phase) => phase !== next);
		if (next?.alone) this.#aloneIsRunning = true;
		return next;
	}

	done({ alone }) {
		if (alone) this.#aloneIsRunning = false;
	}
}

/** Seconds from the first window's connection until the last of `windows` is done with these phases. */
export function lasting(phases, secondsOf, windows) {
	const work = new Work(phases, secondsOf);
	const busy = Array.from({ length: windows }, (_, index) => ({ until: index * OPENS_SECONDS }));
	let end = 0;
	while (busy.length > 0) {
		const window = busy.sort((a, b) => a.until - b.until)[0];
		if (window.phase) work.done(window.phase);
		window.phase = work.take();
		if (!window.phase) busy.shift();
		else end = Math.max(end, (window.until += secondsOf(window.phase)));
	}
	return end;
}

/** A window that saves less isn't worth its memory. */
const WORTH_SECONDS = 4;
export const GB = 2 ** 30;
/** Measured in Studio 0.751: the first window with a multiplayer test's three, and each further one beside it. */
const FIRST_WINDOW = 7 * GB;
const NEXT_WINDOW = 3 * GB;
const LEFT_TO_OTHERS = 4 * GB;
/** On a full processor a third window saved little, and slowed everyone else. */
const IDLE_FOR_THIRD = 0.25;

function processorTime() {
	const times = cpus().map((each) => each.times);
	return { idle: times.reduce((total, { idle }) => total + idle, 0), all: times.flatMap((each) => Object.values(each)).reduce((total, each) => total + each, 0) };
}
const atStart = processorTime();

/** Bytes of memory, and the share of the processor since this was loaded. */
function whatIsFree() {
	const now = processorTime();
	return { memory: freemem(), idle: now.all > atStart.all ? (now.idle - atStart.idle) / (now.all - atStart.all) : 1 };
}

/** How many windows to share these phases out over, none for no phases. `options` are the run's. */
export function windowsFor(phases, secondsOf, options, { memory, idle } = whatIsFree()) {
	if (phases.length === 0) return 0;
	// A server of someone's own has one window, elsewhere the person opens it, and there is one prompt to click Allow in.
	if (options.port || options["allow-capture"] || process.platform !== "win32") return 1;
	const most = Math.min(MOST_WINDOWS, phases.length);
	if (options.windows) return Math.max(1, Math.min(Number(options.windows), most));
	const isRoomFor = (count) => memory >= LEFT_TO_OTHERS + FIRST_WINDOW + (count - 1) * NEXT_WINDOW && (count < 3 || idle >= IDLE_FOR_THIRD);
	let count = 1;
	while (count < most && isRoomFor(count + 1) && lasting(phases, secondsOf, count) - lasting(phases, secondsOf, count + 1) >= WORTH_SECONDS) count += 1;
	return count;
}
