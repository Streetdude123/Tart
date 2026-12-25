// The Studio windows a run has to itself: found, opened, ended, and nothing of them left. The person's own windows and plugins
// are never touched, so every process is matched to the fixture first, and every file by its name.

import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BREAK_MODE_NOTE } from "../../dist/studio-settings.js";
import { REPO, fixtureFile, homeOf, pluginFile } from "./build.mjs";
import { Refused, sleep } from "./studio.mjs";

const run = promisify(execFile);
/** What everything a run installs, and every copy Studio saves of the fixture, is called. */
const OURS = "TartLive";
export const LOCK_PORT = 8800;
/** A run that ended has its window put away in a few seconds. */
const CLAIMED_WITHIN_MS = 15_000;
const ENDED_WITHIN_MS = 15_000;
/** Between a process being asked for and Windows' own time for it. */
const START_SLACK_MS = 5_000;
const LOOK_EVERY_MS = 250;
const PUT_BACK_WITHIN_MS = 10_000;

const studioFolder = (...names) => join(process.env.LOCALAPPDATA, "Roblox", ...names);
const pluginsFolder = () => studioFolder("Plugins");
const autosavesFolder = () => studioFolder("RobloxStudio", "AutoSaves");

const powershell = async (script) => (await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`], { windowsHide: true, maxBuffer: 1 << 24 })).stdout;

const PROCESSES = `$titles = @{}
Get-Process RobloxStudioBeta -ErrorAction SilentlyContinue | ForEach-Object { $titles[$_.Id] = $_.MainWindowTitle }
ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter "Name='RobloxStudioBeta.exe'" | ForEach-Object {
	@{ id = $_.ProcessId; started = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(); title = [string]$titles[[int]$_.ProcessId]; command = [string]$_.CommandLine }
})`;

const quoted = (text) => `'${text.replaceAll("'", "''")}'`;
/** Has Windows start `$line`: whatever mise or rokit started ends when they do, and a kept window and a guard must not. */
const CREATE = `$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $with
if ($made.ReturnValue -ne 0) { throw "Windows couldn't start $($with.CommandLine): $($made.ReturnValue)" }
$made.ProcessId`;

/** Opens a file with the program Windows opens places with. Prints the new process, or what is registered instead of a program. */
// Asked of Windows itself: an app from the Store, the Claude desktop app included, gives whatever it runs an older copy of the registry.
const openPlace = (file) => `$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$command = (Invoke-CimMethod -Namespace root/default -ClassName StdRegProv -MethodName GetStringValue -Arguments @{ hDefKey = [uint32]2147483651; sSubKeyName = "$user\\Software\\Classes\\Roblox.Place\\shell\\Open\\command"; sValueName = '' }).sValue
$program = if ($command -match '^"([^"]+)"') { $Matches[1] }
if (-not $program -or -not (Test-Path -LiteralPath $program)) { return "nothing: $command" }
$with = @{ CommandLine = '"' + $program + '" "' + ${quoted(file)} + '"' }
${CREATE}`;

async function openInStudio(file) {
	const answer = (await powershell(openPlace(file))).trim();
	if (answer.startsWith("nothing")) throw new Refused(`no program that is there is registered for place files (${answer}); start Studio once, or install it`);
	return { id: Number(answer), at: Date.now() };
}

const GUARD = fileURLToPath(new URL("./guard.mjs", import.meta.url));
const startGuard = (...args) => powershell(`$hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; CreateFlags = [uint32]16 }
$with = @{ CommandLine = ${quoted([process.execPath, GUARD, ...args].map((arg) => `"${arg}"`).join(" "))}; ProcessStartupInformation = $hidden }
${CREATE}`);

const names = (title, file) => title.startsWith(file) && !/^\w/.test(title.slice(file.length));
const samePath = (a, b) => a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();

/**
 * Whether a Studio process belongs to the fixture in `file`: a window with it in its title, one started with it or that a
 * run `opened`, unless it shows another place by now, and the server and clients of its tests, which outlive the window they came from.
 */
export function isOfFixture({ id, started, title, command }, file, opened) {
	if (names(title, file)) return true;
	const [, inQuotes, plain] = /-localProjectFile (?:"([^"]*)"|(\S+))/.exec(command) ?? [];
	if (inQuotes ?? plain) return samePath(inQuotes ?? plain, file);
	const isOpened = command.endsWith(`"${file}"`) || (id === opened?.id && Math.abs(started - opened.at) < START_SLACK_MS);
	return isOpened && !title.endsWith(" - Roblox Studio");
}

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
const isAlive = (id) => {
	try {
		return process.kill(id, 0);
	} catch {
		return false;
	}
};

/** A test that has Studio's break mode leaves a note, and only a window that connects can put the mode back. */
const noteIn = (home) => join(home, BREAK_MODE_NOTE);
export const isBreakModeLeft = (home) => Boolean(home) && existsSync(noteIn(home));

/** The plugin does it as it connects. */
export async function untilPutBack(home) {
	for (const deadline = Date.now() + PUT_BACK_WITHIN_MS; isBreakModeLeft(home) && Date.now() < deadline; ) await sleep(50);
}

const studios = async (isWanted) => JSON.parse(await powershell(PROCESSES)).filter(isWanted);

/** Ends every Studio that `isOurs`, and gives how many processes that was. `running` is what was just listed, which takes a second. */
async function endAll(isOurs, running) {
	const deadline = Date.now() + ENDED_WITHIN_MS;
	let ended = 0;
	// A server that is still starting its clients adds to them meanwhile.
	for (running ??= await studios(isOurs); running.length > 0; running = await studios(isOurs)) {
		ended += running.length;
		for (const { id } of running) if (isAlive(id)) process.kill(id);
		while (running.some(({ id }) => isAlive(id))) {
			if (Date.now() > deadline) throw new Error(`the fixture's Studio won't end: process ${running.map(({ id }) => id).join(", ")}`);
			await sleep(20);
		}
	}
	return ended;
}

export class FixtureWindow {
	#tellLost;
	/** Resolves when Studio goes away without this run having ended it. */
	lost = new Promise((resolve) => (this.#tellLost = resolve));
	isLost = false;
	/** Whether a playtest in it couldn't be ended, so nothing else should use it. */
	isBusy = false;
	/** Whether this run opens and closes it, and not the person. */
	isOwn = false;
	/** The process that was started for it, and when: { id, at }. */
	opened;
	#watch;
	#onOpened;

	constructor(number = 1, onOpened = () => {}) {
		this.number = number;
		this.file = fixtureFile(number);
		this.home = homeOf("this", number);
		this.#onOpened = onOpened;
	}

	async open() {
		this.watchOver(await openInStudio(this.file));
		this.#onOpened();
	}

	watchOver(opened) {
		this.isOwn = true;
		this.opened = opened;
		this.#watch = setInterval(() => {
			if (isAlive(opened.id)) return;
			this.unwatch();
			this.isLost = true;
			this.#tellLost();
		}, LOOK_EVERY_MS).unref();
	}

	unwatch() {
		clearInterval(this.#watch);
	}

	/** Ends its Studio and its tests', and gives how many processes that was. */
	end() {
		this.unwatch();
		return endAll((each) => isOfFixture(each, this.file, this.opened));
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

	/** One run at a time on this machine. The port is free again however its owner ends. */
	async claim(file = recordFile()) {
		const deadline = Date.now() + CLAIMED_WITHIN_MS;
		while (!(await this.#listen())) {
			if (Date.now() > deadline) throw new Refused("another live run is using Studio; wait for it to end");
			await sleep(100);
		}
		this.#recordFile = file;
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
		this.all = this.#record.windows.map((_, index) => this.#window(index + 1));
		return true;
	}

	#read() {
		return existsSync(this.#recordFile) ? JSON.parse(readFileSync(this.#recordFile, "utf8")) : undefined;
	}

	#window(number) {
		return new FixtureWindow(number, () => this.#save());
	}

	/** Has `count` windows open with these plugins and no others of ours, and says how. */
	async ready(labels, count) {
		this.all = Array.from({ length: count }, (_, index) => this.#window(index + 1));
		const files = Object.fromEntries([...this.all.map(({ file }) => file), ...labels.map(pluginFile)].map((path) => [path, hash(path)]));
		const left = (this.#record = this.#read());
		await this.#guard;
		const running = await studios(this.#isOurs);
		const windows = count > 1 ? `${count} windows` : "a window";
		if (canReuse(left, files, running, count)) {
			this.all = left.windows.map((_, index) => this.#window(index + 1));
			for (const [index, window] of this.all.entries()) window.watchOver(left.windows[index]);
			// Until this run has ended well, too, they're only windows to clear away.
			this.#save({ run: this.#run, kept: false });
			return `reusing the ${left.windows.length > 1 ? "windows that were" : "window that was"} kept`;
		}
		const ended = await endAll(this.#isOurs, running);
		const isLeft = Boolean(left) || ended > 0;
		const notes = (left?.windows ?? []).map(({ home }) => home).filter((home) => home !== this.all[0].home && isBreakModeLeft(home));
		for (const home of notes) renameSync(noteIn(home), noteIn(this.all[0].home));
		this.#clear();
		mkdirSync(pluginsFolder(), { recursive: true });
		for (const label of labels) copyFileSync(pluginFile(label), join(pluginsFolder(), `${OURS}-${label}.rbxmx`));
		this.#record = { files };
		this.#save({ run: this.#run, kept: false });
		// One that is still opening would outlive the end of a run that another has failed.
		const failed = (await Promise.allSettled(this.all.map((window) => window.open()))).find(({ reason }) => reason);
		if (failed) throw failed.reason;
		return `${isLeft ? "cleared away what an earlier run left, and opened" : "opened"} ${windows}`;
	}

	#save(change) {
		this.#record = { ...this.#record, ...change, windows: this.all.map(({ file, home, opened }) => ({ file, home, ...opened })) };
		mkdirSync(join(this.#recordFile, ".."), { recursive: true });
		writeFileSync(this.#recordFile, JSON.stringify(this.#record));
	}

	/** Also those an earlier run of another worktree left. */
	#isOurs = (process) => [...this.all.map(({ file, opened }) => ({ file, ...opened })), ...(this.#record?.windows ?? [])].some((window) => isOfFixture(process, window.file, window));

	/** Ends every window and its tests. */
	end() {
		for (const window of this.all) window.unwatch();
		return endAll(this.#isOurs);
	}

	/** For a run that has nothing to do in a window: those that were kept stay as they are. */
	release() {
		this.#lock.close();
	}

	/** Leaves them open for the next run. */
	keep() {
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
		for (const { file } of [...this.all, ...(this.#record?.windows ?? [])]) rmSync(`${file}.lock`, { force: true });
		rmSync(this.#recordFile, { force: true });
	}
}
