import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SessionRegistry } from "../bridge/registry.js";
import type { Session } from "../bridge/session.js";
import { config, log } from "../config.js";
import { untilAborted, type CallLimits } from "../limits.js";
import { findTartPlugins, pluginsFolder } from "../plugin-update.js";
import { borrowed } from "../studio-settings.js";
import { NotConnectedError, arrive, machine } from "./arrival.js";
import { clearBuild, hashOf, putInPlace, type PlaceFile } from "./place-files.js";
import { endAll, isSame, isStudio, isTestOf, isTitleOf, isWindowOf, lockedBy, processesConnectedTo, removeLock, sleep, type Started, type StudioProcess } from "./processes.js";
import { oneStart } from "./starts.js";

/** A window that Tart opened. */
interface OpenedWindow extends Started {
	file: string;
	/** Of the file as it was opened. */
	hash: string;
	/** What the file was built from. Only such a file is Tart's to remove. */
	project?: string;
}

export interface OpenedPlace {
	handle: string;
	/** What an agent wouldn't guess of how it got there. */
	note?: string;
}

/** What closing does to the machine and asks of it, for tests to stand in for. */
export const studio = {
	...machine,
	endAll,
	connectedTo: processesConnectedTo,
	oneStart,
	connectWithinMs: 90_000,
	/** For a window that shows its place, when there is no plugin of Tart's to be found. */
	noPluginMs: 10_000,
	settledWithinMs: 5_000,
};
export type StudioMachine = typeof studio;

const RECORD = "opened-windows.json";
const STILL_THERE = "it was open already, and whatever was changed in it is still there";
const CHANGED = "it was open already, and the file has changed since: close() this window and open it again for what the file holds now";
const NOT_OURS = "somebody else had it open already, so Tart won't close it";

const noteOf = ({ file, hash, project }: OpenedWindow) => (project || hashOf(file) === hash ? STILL_THERE : CHANGED);

/** Opens places in Studio windows of their own, and closes those windows and no others. */
export class OpenedWindows {
	private readonly path = join(config.stateDir, RECORD);
	/** By file, for whoever wants it opened again. */
	private readonly closing = new Map<string, Promise<unknown>>();

	constructor(private readonly registry: SessionRegistry, private readonly on: StudioMachine = studio) {}

	/** Read anew each time: what is open outlives this process, and sometimes another one of this home opened it. */
	private read(): OpenedWindow[] {
		try {
			return JSON.parse(readFileSync(this.path, "utf8")) as OpenedWindow[];
		} catch {
			return [];
		}
	}

	private write(windows: OpenedWindow[]): void {
		mkdirSync(dirname(this.path), { recursive: true });
		writeFileSync(`${this.path}.new`, JSON.stringify(windows));
		renameSync(`${this.path}.new`, this.path);
	}

	/** Replaces what is remembered of the window of `next.file`. */
	private remember(next: OpenedWindow): void {
		this.write([...this.read().filter(({ file }) => file !== next.file), next]);
	}

	private forget(gone: OpenedWindow): string | undefined {
		this.write(this.read().filter((each) => !isSame(each, gone)));
		removeLock(gone.file);
		return gone.project === undefined ? undefined : clearBuild(gone.file, gone.hash);
	}

	/** For tart.status(): what each connected window was opened from, and those that aren't connected. */
	async describe(): Promise<{ of: (session: Session) => string | undefined; others: string[] }> {
		const windows = this.read().filter(({ id }) => this.on.isAlive(id));
		const from = ({ file, project }: OpenedWindow) => project ?? file;
		const found = new Map<Session, OpenedWindow>();
		for (const window of windows) {
			const session = await this.sessionOf(window);
			if (session) found.set(session, window);
		}
		const connected = [...found.values()];
		return {
			of: (session) => (found.has(session) ? from(found.get(session)!) : undefined),
			others: windows.filter((window) => !connected.includes(window)).map((window) => `opened by Tart, not connected: ${from(window)} (process ${window.id})`),
		};
	}

	async open(place: PlaceFile, discard: boolean, say: (what: string) => void, limits?: CallLimits): Promise<OpenedPlace> {
		if (process.platform !== "win32") throw new Error("Tart can open and close Studio windows on Windows only. Ask the user to open the place");
		// Asked again after the bridge was lost: its build is where Studio opens it already.
		if (place.built && !existsSync(place.built)) place = { ...place, built: undefined };
		const already = await this.asOpened(place);
		if (already) return already;
		// Two agents that ask for the same file get the same window, as the second only looks once the first is done.
		const work = this.registry.whileServing(this.on.oneStart(() => this.openInTurn(place, discard, say)));
		// A Studio that has been started goes on starting, and until it's up no other may.
		return limits ? untilAborted(work, limits.signal) : work;
	}

	/** The window Tart opened for just this, if it's connected, which takes no look at all of Studio and no turn. */
	private async asOpened({ file, built }: PlaceFile): Promise<OpenedPlace | undefined> {
		const mine = this.read().find((window) => window.file === file);
		if (!mine || lockedBy(file) !== mine.id) return undefined;
		const session = await this.sessionOf(mine);
		if (!session || session.isEnding) return undefined;
		if (built && hashOf(built) !== mine.hash) return undefined;
		if (built) clearBuild(built, mine.hash);
		return { handle: this.registry.handleOf(session), note: noteOf(mine) };
	}

	private async openInTurn(place: PlaceFile, discard: boolean, say: (what: string) => void): Promise<OpenedPlace> {
		const { file } = place;
		await this.closing.get(file);
		const listed = (await this.on.list()).filter(isStudio);
		let kept: string | undefined;
		for (const window of this.read().filter((window) => !listed.some((each) => isSame(each, window)))) {
			const saved = this.forget(window);
			if (window.file === file) kept = saved;
		}

		const mine = this.read().find((window) => window.file === file);
		const already = listed.find((each) => isWindowOf(each, file, mine));
		if (!already) return this.start(place, putInPlace(place, mine?.hash) ?? kept, say);

		const build = place.built && hashOf(place.built);
		if (build === undefined || build === mine?.hash) {
			if (build) clearBuild(place.built!, build);
			// It stays whose it was.
			return { handle: await this.connected(file, already, say), note: mine ? noteOf(mine) : NOT_OURS };
		}
		const session = await this.sessionOf(already);
		if (session?.tests.live.length) throw this.stale(place, build, "a playtest is running in it. Stop that first");
		try {
			await this.end(session, mine, listed, discard);
		} catch (err) {
			throw this.stale(place, build, (err as Error).message);
		}
		const opened = await this.start(place, putInPlace(place), say);
		return { ...opened, note: `its files had changed, so the window it was open in was closed for this new one, without what was changed there${opened.note ? `; ${opened.note}` : ""}` };
	}

	private stale(place: PlaceFile, build: string, why: string): Error {
		clearBuild(place.built!, build);
		return new Error(`${basename(place.file)} is open from an older build of ${place.project}, and that window couldn't be closed for the new one: ${why}`);
	}

	private async start({ file, project }: PlaceFile, kept: string | undefined, say: (what: string) => void): Promise<OpenedPlace> {
		if (!existsSync(file)) throw new Error(`${file} is gone. Open it again`);
		const hash = hashOf(file);
		const handle = await this.connected(file, undefined, say, (opened) => this.remember({ ...opened, file, project, hash }));
		return { handle, note: kept && `what somebody had saved in the last build is in ${kept} now` };
	}

	/** The window's handle, once its plugin is there. */
	private async connected(file: string, opened: Started | undefined, say: (what: string) => void, onOpened: (opened: Started) => void = () => {}): Promise<string> {
		let current = opened;
		let isOver = false;
		let shownAt: number | undefined;
		const connect = async (): Promise<Session> => {
			for (;;) {
				const session = current && (await this.sessionOf(current));
				if (session || isOver) return session as Session;
				await this.changed(this.on.lookEveryMs);
			}
		};
		const whyNot = async () => {
			const refused = await this.refusalOf(current!);
			if (refused) return `${basename(file)} opened, but ${refused}`;
			if (findTartPlugins().length > 0) return undefined;
			shownAt ??= lockedBy(file) === current!.id ? Date.now() : undefined;
			return shownAt && Date.now() - shownAt > this.on.noPluginMs ? `${basename(file)} opened, but Tart's plugin isn't in ${pluginsFolder()}. Ask the user to install it (Tart's README says how), then repeat this call` : undefined;
		};
		const take = (next: Started) => {
			current = next;
			onOpened({ id: next.id, started: next.started });
		};
		try {
			const session = await arrive({ file, opened, connect, withinMs: this.on.connectWithinMs, onOpened: take, whyNot, say }, this.on);
			return this.registry.handleOf(session);
		} catch (err) {
			if (err instanceof NotConnectedError) err.message += ". The window stays open: ask the user to press Connect in its Tart panel (Plugins tab), then repeat this call";
			throw err;
		} finally {
			isOver = true;
		}
	}

	private changed(withinMs: number): Promise<void> {
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				this.registry.off("changed", done);
				resolve();
			};
			const timer = setTimeout(done, withinMs);
			this.registry.once("changed", done);
		});
	}

	/** Which process has the other end of this window's connection, by Windows' own word. It keeps it for as long as the connection lasts. */
	private async processOf(session: Session): Promise<number | undefined> {
		const { from } = session;
		if (!from) return undefined;
		from.process ??= (await this.on.connectedTo(from.to)).get(from.port);
		return from.process;
	}

	private async sessionOf({ id }: Started): Promise<Session | undefined> {
		for (const session of this.registry.all()) if ((await this.processOf(session)) === id) return session;
		return undefined;
	}

	/** Why the plugin in that process was turned away, if it was. */
	private async refusalOf({ id }: Started): Promise<string | undefined> {
		for (const { why, from } of this.registry.refused.values()) if ((await this.on.connectedTo(from.to)).get(from.port) === id) return why;
		return undefined;
	}

	/** Ends a window that Tart opened, and says so. */
	async close(session: Session, discard: boolean): Promise<string> {
		const id = await this.processOf(session);
		const mine = this.read().find((window) => window.id === id);
		const work = this.registry.whileServing(this.on.list().then((listed) => this.end(session, mine, listed.filter(isStudio), discard)));
		if (mine) this.closing.set(mine.file, work.catch(() => {}));
		try {
			const kept = await work;
			return `closed ${basename(mine!.file)}; nothing that was changed in it was saved${kept ? `, but for what somebody had saved in it before: ${kept}` : ""}`;
		} finally {
			if (mine) this.closing.delete(mine.file);
		}
	}

	/**
	 * Every fact has to say that this is the window Tart opened and that it still shows what it was opened with: the
	 * connection's other end, the process's number and start, its title, and Studio's lock on the file.
	 */
	private async end(session: Session | undefined, mine: OpenedWindow | undefined, listed: StudioProcess[], discard: boolean): Promise<string | undefined> {
		const refuse = (why: string) => new Error(`${why}, so Tart won't close it: only the user can`);
		if (!mine) throw refuse("Tart didn't open this window");
		const window = listed.find((each) => isSame(each, mine));
		if (!window) throw refuse("the window Tart opened with that file is gone, and this is another one");
		if (session && (await this.processOf(session)) !== mine.id) throw refuse("this isn't surely the window that Tart opened");
		if (!isTitleOf(window.title, mine.file) || (lockedBy(mine.file) ?? mine.id) !== mine.id) throw refuse(`this window shows ${window.title || "something else"} by now, and not ${mine.file}`);
		if (!discard) {
			const why = await this.whyKeep(session);
			if (why) throw new Error(`${why}. Closing would lose what isn't saved, so ask the user first. close({discard: true}) closes it anyway`);
		}
		if (session) await this.endTests(session);

		// Its tests' server and clients outlive it.
		const isTest = ({ command }: StudioProcess) => isTestOf(command, mine.file) === true && Number(/-editpid (\d+)/i.exec(command)?.[1] ?? mine.id) === mine.id;
		if (session) session.isEnding = true;
		await this.on.endAll((each) => isTest(each) || (isSame(each, mine) && isTitleOf(each.title, mine.file)));
		if (this.on.isAlive(mine.id) && (await this.on.list()).some((each) => isSame(each, mine))) {
			if (session) session.isEnding = false;
			throw refuse("this window went on to another place just now");
		}
		for (const until = Date.now() + this.on.settledWithinMs; session?.isOpen && Date.now() < until; ) await sleep(20);
		return this.forget(mine);
	}

	/** Why the person may want the window, or undefined when nobody but Tart has touched it. */
	private async whyKeep(session: Session | undefined): Promise<string | undefined> {
		if (!session) return "Its plugin isn't connected, so nobody can tell whether it was changed by hand";
		if (session.tests.live.some(({ byTart }) => !byTart)) return "Somebody is playtesting in it";
		const reply = await session.call("peer", { action: "others did" }).catch(() => undefined);
		const what = reply?.isError ? undefined : (reply?.structuredContent as { what?: unknown } | undefined)?.what;
		if (what === false) return undefined;
		return typeof what === "string" ? `It was changed by someone or something other than Tart: ${what}` : "It didn't answer whether it was changed by hand";
	}

	/** From inside, so that what they borrowed of Studio's settings is put back and saved. */
	private async endTests({ tests }: Session): Promise<void> {
		for (const test of tests.live) {
			const problem = await test.stop();
			if (problem) log(`closing a window with a playtest that didn't end: ${problem}`);
		}
		for (const until = Date.now() + borrowed.savedWithinMs + 1_000; Object.keys(borrowed.read()).length > 0 && Date.now() < until; ) await sleep(50);
	}
}
