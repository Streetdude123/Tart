// The Studio windows a run has to itself. The person's own are never touched, so a process is matched to the fixture first, and a file by its name.

import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NotOpenedError, arrive, untilUpdated } from "../../dist/studio/arrival.js";
import { CREATE, endAll, isAlive, isOfPlace, isStudio, listProcesses, powershell, quoted } from "../../dist/studio/processes.js";
import { oneStart } from "../../dist/studio/starts.js";
import { BORROWED } from "../../dist/studio-settings.js";
import { OPENS, REPO, fixtureFile, homeOf, pluginFile } from "./build.mjs";
import { Refused, sleep } from "./studio.mjs";

/** What everything a run installs, and every copy Studio saves of the fixture, is called. */
const OURS = "TartLive";
export const LOCK_PORT = 8800;
const CLAIMED_WITHIN_MS = 30_000;
const LOOK_EVERY_MS = 250;
export const CLOSED = "the fixture's Studio window closed";
const PUT_BACK_WITHIN_MS = 10_000;

const studioFolder = (...names) => join(process.env.LOCALAPPDATA, "Roblox", ...names);
const pluginsFolder = () => studioFolder("Plugins");
const autosavesFolder = () => studioFolder("RobloxStudio", "AutoSaves");

const GUARD = fileURLToPath(new URL("./guard.mjs", import.meta.url));
const startGuard = (...args) => powershell(`$hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; CreateFlags = [uint32]16 }
$with = @{ CommandLine = ${quoted([process.execPath, GUARD, ...args].map((arg) => `"${arg}"`).join(" "))}; ProcessStartupInformation = $hidden }
${CREATE}`);

/** Whether the windows that were kept have loaded what this run needs, are all still there, and are no fewer than it wants. */
export function canReuse(left, files, running, wanted) {
	const isAsLeft = left?.kept && running.length === left.windows.length && left.windows.every(({ id }) => running.some((each) => each.id === id));
	return Boolean(isAsLeft) && wanted <= left.windows.length && Object.entries(files).every(([path, hash]) => left.files[path] === hash);
}

export function removeOurs(folder) {
	if (!existsSync(folder)) return;
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		if (entry.isFile() && entry.name.startsWith(OURS)) rmSync(join(folder, entry.name), { force: true });
	}
}

/** Kept by the clone, not the worktree: they share Studio's folders, so any of them can clear up after another. */
function recordFile() {
	const git = execFileSync("git", ["-C", REPO, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
	return join(git, "..", ".local", "live-window.json");
}

const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** What a test borrowed of Studio's settings is noted, and only a window that connects can put it back. */
const noteIn = (home) => join(home, BORROWED);
export const isAnythingBorrowed = (home) => Boolean(home) && existsSync(noteIn(home));

/** The plugin does it as it connects. */
export async function untilPutBack(home) {
	for (const deadline = Date.now() + PUT_BACK_WITHIN_MS; isAnythingBorrowed(home) && Date.now() < deadline; ) await sleep(50);
}

/** Those that the server for tart.open has open, by its own record. */
const RECORD_OF_OPENED = "opened-windows.json";
function openedIn(home) {
	const file = join(home, RECORD_OF_OPENED);
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
}

export class FixtureWindow {
	#tellLost;
	/** Resolves when Studio goes away after it connected, without this run having ended it. */
	lost = new Promise((resolve) => (this.#tellLost = resolve));
	isLost = false;
	/** Whether a playtest in it couldn't be ended, so nothing else should use it. */
	isBusy = false;
	/** The process that was started for it: { id, started }. */
	opened;
	#watch;
	#onOpened;

	/** `isOwn` when a run opens and closes it, and not the person. */
	constructor(number = 1, isOwn = false, onOpened = () => {}) {
		Object.assign(this, { number, isOwn, file: fixtureFile(number), home: homeOf("this", number) });
		this.#onOpened = onOpened;
	}

	#nowIs(opened) {
		this.opened = opened;
		this.#onOpened();
	}

	/** Opens it unless it is, and gives what `connect` does once the plugin is there, or undefined if it isn't `isNeeded` by its turn to start. */
	arrive(connect, { withinMs, say, isNeeded = () => true }) {
		return oneStart(async () => {
			if (!isNeeded()) return undefined;
			const told = say && ((what) => what.includes("updating") && say(what));
			const answer = await arrive({ file: this.file, opened: this.opened, connect, withinMs, say: told, onOpened: (opened) => this.#nowIs(opened) });
			this.#watchOver();
			return answer;
		}).catch((err) => {
			throw err instanceof NotOpenedError ? new Refused(err.message, { cause: err }) : err;
		});
	}

	#watchOver() {
		this.unwatch();
		const { id } = this.opened;
		this.#watch = setInterval(() => {
			if (isAlive(id)) return;
			this.unwatch();
			this.isLost = true;
			this.#tellLost();
		}, LOOK_EVERY_MS).unref();
	}

	unwatch() {
		clearInterval(this.#watch);
	}

	/** Ends its Studio and its tests', and gives how many processes that was. */
	async end() {
		this.unwatch();
		const ended = await endAll((each) => isOfPlace(each, this.file, this.opened));
		this.opened = undefined;
		return ended;
	}
}

/** All windows of one run, and what they share: the lock, the plugins and the record of what to put away. */
export class FixtureWindows {
	all = [];
	#lock;
	#run = randomUUID();
	#guard;
	#record;
	#recordFile;
	#listed;

	/** One run at a time on this machine. The port is free again however its owner ends. */
	async claim(file = recordFile()) {
		const deadline = Date.now() + CLAIMED_WITHIN_MS;
		while (!(await this.#listen())) {
			if (Date.now() > deadline) throw new Refused("another live run is using Studio; wait for it to end");
			await sleep(100);
		}
		this.#recordFile = file;
		// Listing takes a second, which the build goes on for anyway.
		this.#listed = listProcesses();
		this.#listed.catch(() => {});
	}

	#listen() {
		const lock = createServer((guard) => guard.on("error", () => {}).unref());
		return new Promise((resolve, reject) => {
			lock.once("error", (err) => (err.code === "EADDRINUSE" ? resolve(false) : reject(err)));
			lock.listen({ host: "127.0.0.1", port: LOCK_PORT, exclusive: true }, () => {
				this.#lock = lock.unref();
				resolve(true);
			});
		});
	}

	/** Has another process put the windows away should this one end before it did, by Ctrl+C or any other way. */
	guard() {
		this.#guard = startGuard(this.#run, this.#recordFile);
		// Whoever opens a window awaits it.
		this.#guard.catch(() => {});
	}

	/** Takes over from `run`, unless that saw to its windows itself or another run did. */
	adopt(run) {
		this.#record = this.#read();
		if (this.#record?.run !== run || this.#record.kept) return false;
		this.#takeOver();
		return true;
	}

	#read() {
		return existsSync(this.#recordFile) ? JSON.parse(readFileSync(this.#recordFile, "utf8")) : undefined;
	}

	#window(number) {
		return new FixtureWindow(number, true, () => this.#save());
	}

	#takeOver() {
		this.all = this.#record.windows.map(({ number, file, home, ...opened }) => Object.assign(this.#window(number), { opened: opened.id && opened }));
	}

	/** Makes `count` windows ready to be opened with these plugins and no others of ours. Says what it found, if anything. */
	async ready(labels, count) {
		this.all = Array.from({ length: count }, (_, index) => this.#window(index + 1));
		const files = Object.fromEntries([...this.all.map(({ file }) => file), ...labels.map(pluginFile)].map((path) => [path, hash(path)]));
		const left = (this.#record = this.#read());
		await this.#guard;
		const running = (await this.#listed).filter((each) => isStudio(each) && isAlive(each.id) && this.#isOurs(each));
		if (canReuse(left, files, running, count)) {
			this.#takeOver();
			// Until this run has ended well, too, they're only windows to clear away.
			this.#save({ run: this.#run, kept: false });
			return `reusing the ${left.windows.length > 1 ? "windows that were" : "window that was"} kept`;
		}
		const ended = await endAll(this.#isOurs, running);
		const notes = (left?.windows ?? []).map(({ home }) => home).filter((home) => home !== this.all[0].home && isAnythingBorrowed(home));
		for (const home of notes) renameSync(noteIn(home), noteIn(this.all[0].home));
		this.#clear();
		mkdirSync(pluginsFolder(), { recursive: true });
		for (const label of labels) copyFileSync(pluginFile(label), join(pluginsFolder(), `${OURS}-${label}.rbxmx`));
		this.#record = { files, opens: homeOf("this", OPENS) };
		this.#save({ run: this.#run, kept: false });
		return left || ended > 0 ? "cleared away what an earlier run left" : undefined;
	}

	#save(change) {
		this.#record = { ...this.#record, ...change, windows: this.all.map(({ number, file, home, opened }) => ({ number, file, home, ...opened })) };
		mkdirSync(join(this.#recordFile, ".."), { recursive: true });
		writeFileSync(this.#recordFile, JSON.stringify(this.#record));
	}

	/** Also those an earlier run of another worktree left. */
	#left() {
		return [...(this.#record?.windows ?? []), ...(this.#record?.opens ? openedIn(this.#record.opens) : [])];
	}

	#isOurs = (process) => [...this.all.map(({ file, opened }) => ({ file, ...opened })), ...this.#left()].some((window) => isOfPlace(process, window.file, window));

	/** Ends every window and its tests. */
	async end() {
		for (const window of this.all) window.unwatch();
		// What the installer is about to open would stay behind.
		for (const window of this.all.filter(({ opened }) => opened?.isUpdating)) await untilUpdated(window.file).catch(() => {});
		await endAll(this.#isOurs);
		for (const window of this.all) window.opened = undefined;
	}

	/** For a run that has nothing to do in a window: those that were kept stay as they are. */
	release() {
		this.#lock.close();
	}

	/** Leaves them open for the next run. */
	keep() {
		this.all = this.all.filter(({ opened }) => opened);
		for (const window of this.all) window.unwatch();
		this.#save({ kept: true });
		this.#lock.close();
	}

	/** Leaves nothing of windows that have ended. */
	forget() {
		this.#clear();
		this.#lock.close();
	}

	#clear() {
		removeOurs(pluginsFolder());
		removeOurs(autosavesFolder());
		// It names a process that is gone, and Studio takes whoever has that number next for another editor.
		for (const { file } of [...this.all, ...this.#left()]) rmSync(`${file}.lock`, { force: true });
		if (this.#record?.opens) for (const name of [RECORD_OF_OPENED, "places"]) rmSync(join(this.#record.opens, name), { recursive: true, force: true });
		rmSync(this.#recordFile, { force: true });
	}
}
