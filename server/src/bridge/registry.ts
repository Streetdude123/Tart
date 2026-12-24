import { EventEmitter } from "node:events";
import { config, log } from "../config.js";
import type { Manifest } from "../manifest.js";
import type { ToolDefinition } from "../protocol.js";
import type { LinkedSocket } from "./links.js";
import { RETURN_MS } from "./calls.js";
import { Playtest } from "./playtest.js";
import { systemProcesses, type ProcessTable } from "./processes.js";
import { Session } from "./session.js";
import { handleFor, sanitizeName, type ReturningWindow, type Windows } from "./windows.js";

export interface ExposedTool {
	/** The name the MCP client sees — bare, or place-prefixed when 2+ places are known. */
	exposedName: string;
	placeId: string;
	placeName: string;
	/** Present only while the place is connected. */
	session?: Session;
	tool: ToolDefinition;
	/** Key-sorted JSON of tool, so an unchanged definition compares equal across reconnects. */
	fingerprint: string;
}

interface Contributor {
	placeId: string;
	placeName: string;
	tools: ToolDefinition[];
	/** Distinguishes two Studio windows showing the same place. */
	discriminator: string;
	session?: Session;
}

/** What an attach came to: the seat it took, or why it was refused and whether asking again could help. */
export type Attached = { owner: Session; test: Playtest; index: number } | { problem: string; retry: boolean };

const REMEMBERED_SHOWN = 3;

/**
 * Live sessions keyed by sessionId — one per Studio window, so the same place open
 * twice is two sessions — merged with the disk manifest so tools stay listed while
 * their place is closed. Emits "changed" whenever the exposed list or the set of windows shifts.
 */
export class SessionRegistry extends EventEmitter {
	private readonly sessions = new Map<string, Session>();
	private exposed = new Map<string, ExposedTool>();
	/** By sessionId, and kept once given, so a window that reconnects is still called the same. */
	private readonly handles = new Map<string, string>();
	private readonly returning = new Map<string, ReturningWindow>();
	private readonly settlesAt = Date.now() + RETURN_MS;
	private announced = "";

	constructor(
		private readonly manifest: Manifest,
		readonly processes: ProcessTable = systemProcesses,
	) {
		super();
		this.rebuild();
	}

	get(sessionId: string): Session | undefined {
		return this.sessions.get(sessionId);
	}

	/**
	 * A playtest DataModel hangs off the edit session rather than joining the registry. It runs the
	 * same plugin and knows the same tools, but listing it would advertise every tool a second
	 * time — what it's actually for is being somewhere a call can be sent.
	 */
	async attachPeer(peer: Session, uptimeSeconds = 0): Promise<Attached> {
		const owner = await this.windowOf(peer);
		if (!owner) {
			const problem = peer.testId
				? `the Studio window that started it isn't connected (session ${peer.linkId})`
				: "Gizmo couldn't tell which connected Studio window it belongs to. Start it with Gizmo's playtest tool instead";
			return { problem, retry: true };
		}
		peer.linkId = owner.sessionId;

		let test = owner.test;
		if (test && peer.testId === test.id && !test.live) return { problem: `that playtest is over: ${test.ended}`, retry: false };
		if (test?.live && peer.testId && peer.testId !== test.id) return { problem: "a newer playtest took its place", retry: false };

		// The window is certain by now and runs one test at a time, so a second server means the first one's test is over.
		const second = peer.role === "server" && !peer.testId && test?.server && test.server.sessionId !== peer.sessionId;
		if (!test?.live || (second && !test.byGizmo)) test = this.beginTest(owner, false, peer.testId);
		peer.testId = test.id;

		const index = test.join(peer, uptimeSeconds);
		log(`playtest ${index === 0 ? "server" : `client ${index}`} attached to ${owner.placeName}`);
		return { owner, test, index };
	}

	/** Seats a DataModel that came through its own window's link, so there is nothing to work out about where it belongs. */
	attachLinked(peer: Session, link: LinkedSocket, uptimeSeconds: number): Attached {
		const owner = link.window;
		// A window runs one test at a time, so a second server means the first one's test is over.
		if (peer.role === "server" && link.test.server) {
			link.test.unlink(link);
			this.beginTest(owner, false).link(link);
		}
		const { test } = link;
		link.peer = peer;
		peer.testId = test.id;
		const index = test.join(peer, uptimeSeconds);
		log(`playtest ${index === 0 ? "server" : `client ${index}`} attached to ${owner.placeName}`);
		return { owner, test, index };
	}

	/** The playtest a DataModel that Studio has just linked to this window is part of. */
	openTest(owner: Session): Playtest {
		return owner.test?.live && !owner.test.closing ? owner.test : this.beginTest(owner, false);
	}

	/** Starts a window's next playtest. It can only run one, so whichever it had is over. */
	beginTest(owner: Session, byGizmo: boolean, id?: string): Playtest {
		owner.test?.end("a newer playtest took its place");
		owner.test = new Playtest(byGizmo, id);
		return owner.test;
	}

	/**
	 * A test the window started carries the window's own id. For one a person started, the operating
	 * system knows: a peer's process is its window's, or was launched by it or by another peer's.
	 */
	private async windowOf(peer: Session): Promise<Session | undefined> {
		if (peer.testId && peer.linkId) return this.sessions.get(peer.linkId);

		const pid = await peer.pid;
		if (pid !== undefined) {
			const own = await this.windowWithProcess(pid, peer);
			if (own) return own;
			const parent = await this.processes.parentOf(pid);
			const launcher = parent === undefined ? undefined : await this.windowWithProcess(parent, peer);
			if (launcher) return launcher;
		}
		// Plugins from before testId send whichever window connected last, which is better than nothing only here.
		return peer.linkId ? this.sessions.get(peer.linkId) : undefined;
	}

	private async windowWithProcess(pid: number, except: Session): Promise<Session | undefined> {
		for (const window of [...this.sessions.values()].reverse()) {
			for (const session of [window, window.peers.server, ...window.peers.clients]) {
				if (session && session !== except && (await session.pid) === pid) return window;
			}
		}
		return undefined;
	}

	add(session: Session): void {
		// A plugin reload can leave the old socket alive; evict it so it doesn't hold names.
		const previous = this.sessions.get(session.sessionId);
		if (previous) {
			// The playtest and its context are the window's, not the connection's.
			session.test = previous.test;
			session.context = previous.context;
			previous.test = undefined;
			previous.dispose(`replaced by a new connection from ${session.placeName}`);
			previous.closeSocket();
		}

		this.sessions.set(session.sessionId, session);
		this.returning.delete(session.sessionId);
		// Only the window knows how a test it started is doing: it says which one it's still inside, if any.
		const { test, testId } = session;
		if (test?.live && test.byGizmo && test.id !== testId) test.end("the playtest ended");
		if (testId && test?.id !== testId) this.beginTest(session, true, testId);
		this.manifest.record(session.placeId, session.placeName, session.tools);
		log(`${session.placeName} connected with ${session.tools.length} tool(s)`);
		this.rebuild();
	}

	remove(session: Session): void {
		if (this.sessions.get(session.sessionId) !== session) return;
		const window = this.windows().open.find((open) => open.handle === this.handleOf(session));
		if (window) this.returning.set(session.sessionId, { ...window, until: Date.now() + RETURN_MS });
		this.sessions.delete(session.sessionId);
		log(`${session.placeName} disconnected`);
		this.rebuild();
	}

	updateTools(session: Session, tools: ToolDefinition[]): void {
		session.tools = tools;
		this.manifest.record(session.placeId, session.placeName, tools);
		log(`${session.placeName} re-registered ${tools.length} tool(s)`);
		this.rebuild();
	}

	list(): ExposedTool[] {
		return [...this.exposed.values()];
	}

	hasSessions(): boolean {
		return this.sessions.size > 0;
	}

	/** True while a call is in flight or a playtest is running, when dropping the sockets would lose work. */
	isBusy(): boolean {
		return [...this.sessions.values()].some((session) => {
			return session.hasPendingCalls || session.test?.live === true;
		});
	}

	/** One line per live Studio session, then the few most recently seen remembered places, for gizmo_status. */
	describe(): string[] {
		const lines: string[] = [];
		if (this.sessions.size === 0) lines.push("connected Studio sessions: none");
		for (const session of this.sessions.values()) {
			const peers = [session.peers.server ? "server" : "", ...session.peers.clients.map((_, i) => `client${i + 1}`)].filter(Boolean);
			lines.push(
				`connected: "${session.placeName}" placeId=${session.placeId} session=${windowTag(session)} ` +
					`tools=${session.tools.length}` + (peers.length ? ` playtest=[${peers.join(", ")}]` : ""),
			);
		}
		const connectedPlaces = new Set([...this.sessions.values()].map((session) => session.placeId));
		const remembered = [...this.manifest.all()]
			.filter(([placeId]) => !connectedPlaces.has(placeId))
			.sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt));
		for (const [placeId, entry] of remembered.slice(0, REMEMBERED_SHOWN)) {
			lines.push(`remembered (not connected): "${entry.placeName}" placeId=${placeId} last seen ${entry.updatedAt}`);
		}
		const hidden = remembered.length - REMEMBERED_SHOWN;
		if (hidden > 0) lines.push(`...and ${hidden} older remembered place(s) in ${config.manifestPath}`);
		return lines;
	}

	/** Takes a name from the listing, or `<handle>__<tool>`, which means the same window however many are open. */
	resolve(name: string): ExposedTool | undefined {
		const [handle, base] = name.split("__");
		for (const exposed of this.exposed.values()) {
			if (exposed.session && exposed.tool.name === base && this.handleOf(exposed.session) === handle) return exposed;
		}
		return this.exposed.get(name);
	}

	/** When whichever window `name` means will have come back by. In the past if it isn't on its way. */
	expectedBy(name: string): number {
		const [prefix, base] = name.split("__");
		const back = [...this.returning.values()].filter((window) => (base === undefined ? window.prefix === "" : window.handle === prefix || window.prefix === prefix));
		return Math.max(this.settlesAt, ...back.map(({ until }) => until));
	}

	windows(): Windows {
		const prefixes = new Map<string, string>();
		for (const { exposedName, session, tool } of this.exposed.values()) {
			if (session) prefixes.set(session.sessionId, exposedName.slice(0, -tool.name.length).replace(/__$/, ""));
		}
		const open = [...this.sessions.values()]
			.sort((a, b) => a.placeId.localeCompare(b.placeId) || a.sessionId.localeCompare(b.sessionId))
			.map((session) => ({
				handle: this.handleOf(session),
				name: session.placeName,
				placeId: session.placeId,
				prefix: prefixes.get(session.sessionId) ?? "",
			}));
		const now = Date.now();
		return { open, returning: [...this.returning.values()].filter(({ until }) => until > now), settlesAt: this.settlesAt };
	}

	windowNamed(handle: string): Session | undefined {
		return [...this.sessions.values()].find((session) => this.handleOf(session) === handle);
	}

	private handleOf({ sessionId, placeName }: Session): string {
		const known = this.handles.get(sessionId);
		if (known) return known;
		const taken = new Set(this.handles.values());
		const handle = handleFor(placeName, sessionId, (candidate) => taken.has(candidate));
		this.handles.set(sessionId, handle);
		return handle;
	}

	private contributors(): Contributor[] {
		const live: Contributor[] = [...this.sessions.values()].map((session) => ({
			placeId: session.placeId,
			placeName: session.placeName,
			tools: session.tools,
			discriminator: session.sessionId,
			session,
		}));

		if (!config.listOfflineTools) return live.sort(byPlace);

		const connectedPlaces = new Set(live.map((entry) => entry.placeId));
		const offline: Contributor[] = [];
		for (const [placeId, entry] of this.manifest.all()) {
			if (connectedPlaces.has(placeId)) continue;
			offline.push({
				placeId,
				placeName: entry.placeName,
				tools: entry.tools,
				discriminator: placeId,
			});
		}

		// sessions re-enter the Map at the end on reconnect, so order by place to keep the listing stable
		return [...live.sort(byPlace), ...offline.sort(byPlace)];
	}

	private rebuild(): void {
		const contributors = this.contributors();
		const prefixes = this.assignPrefixes(contributors);
		const next = new Map<string, ExposedTool>();

		for (const [index, contributor] of contributors.entries()) {
			const prefix = prefixes[index];
			const toolsByName = [...contributor.tools].sort((a, b) => a.name.localeCompare(b.name));
			for (const tool of toolsByName) {
				// Internal tools are still callable through tool/invoke; they just aren't offered.
				if (tool.tags?.internal) continue;
				const exposedName = prefix ? `${prefix}__${tool.name}` : tool.name;
				const fingerprint = JSON.stringify(tool, sortedKeys);
				const exposed: ExposedTool = {
					exposedName,
					placeId: contributor.placeId,
					placeName: contributor.placeName,
					// key-sorted copy, so the advertised schema bytes don't depend on plugin table order
					tool: JSON.parse(fingerprint) as ToolDefinition,
					fingerprint,
				};
				if (contributor.session) exposed.session = contributor.session;
				next.set(exposedName, exposed);
			}
		}

		const relisted = !sameListing(this.exposed, next);
		this.exposed = next;
		// One window can take another's place without a single tool name changing.
		const windows = JSON.stringify(this.windows());
		if (relisted || windows !== this.announced) this.emit("changed");
		this.announced = windows;
	}

	/** One contributor means bare names. Two or more means everything is namespaced. */
	private assignPrefixes(contributors: Contributor[]): (string | undefined)[] {
		if (contributors.length < 2) return contributors.map(() => undefined);

		const counts = new Map<string, number>();
		for (const contributor of contributors) {
			const base = sanitizeName(contributor.placeName);
			counts.set(base, (counts.get(base) ?? 0) + 1);
		}

		// Two windows on one place, or two places sharing a name, both land here.
		return contributors.map((contributor) => {
			const base = sanitizeName(contributor.placeName);
			return (counts.get(base) ?? 0) > 1 ? `${base}_${contributor.discriminator.slice(-4)}` : base;
		});
	}
}

/** The same four characters that tell two like-named windows apart in tool names and in the panel. */
function windowTag(session: Session): string {
	return session.sessionId.slice(-4);
}

function byPlace(a: Contributor, b: Contributor): number {
	return a.placeId.localeCompare(b.placeId) || a.discriminator.localeCompare(b.discriminator);
}

function sortedKeys(_key: string, value: unknown): unknown {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
	return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
}

// Order counts too: the client caches the listing as a byte prefix, so a reshuffle is a change.
function sameListing(a: Map<string, ExposedTool>, b: Map<string, ExposedTool>): boolean {
	if (a.size !== b.size) return false;
	const nextEntries = [...b.values()];
	let index = 0;
	for (const tool of a.values()) {
		const other = nextEntries[index++];
		if (!other || other.exposedName !== tool.exposedName || other.fingerprint !== tool.fingerprint) return false;
	}
	return true;
}
