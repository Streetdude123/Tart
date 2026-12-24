import { createServer, type IncomingMessage as HttpRequest } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { DroppedCalls, type AskedCall } from "./calls.js";
import { createHttpPeerHandler } from "./http-peer.js";
import { config, log } from "../config.js";
import { RequestLimits } from "../limits.js";
import { isValidToken } from "../auth.js";
import {
	MIN_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	GizmoCloseCode,
	GizmoErrorCode,
	isResponse,
	validateToolDefinitions,
	type HelloParams,
	type IncomingMessage,
	type JsonRpcRequest,
	type ProgressParams,
	type RevisionParams,
	type ToolDefinition,
	type ToolsChangedParams,
} from "../protocol.js";
import { refusal, runPostProcess, settle } from "../postprocess.js";
import { rojoMap, type ScriptHash } from "../rojo.js";
import { readLedger, writeLedger } from "../ledger.js";
import { readFileSync, writeFileSync } from "node:fs";
import { callWithLibs } from "../lib-ship.js";
import { LinkedPeers, LinkedSocket, mayOpen, openedAt, type LinkedHello } from "./links.js";
import { PartJoiner } from "./parts.js";
import type { Playtest } from "./playtest.js";
import { routeFor, ownerOf } from "./routing.js";
import { Session, type ProgressUpdate } from "./session.js";
import type { Attached, SessionRegistry } from "./registry.js";
import type { ToolService } from "../mcp.js";
import { runsLatestSource } from "../build-stamp.js";
import { applyPluginUpdate, pendingPluginUpdate } from "../plugin-update.js";
import { applyServerUpdate, gitProblem, headCommit, pendingServerUpdate, runningCommit } from "../server-update.js";

const HANDSHAKE_TIMEOUT_MS = 5_000;
const ROBLOX_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*roblox\.com$/i;

/** Resolves once listening; rejects with the bind error (EADDRINUSE when another Gizmo owns the port). */
export function startBridge(registry: SessionRegistry, service: ToolService): Promise<WebSocketServer> {
	return new Promise((resolve, reject) => {
		const dropped = new DroppedCalls();
		const connect = (socket: WebSocket, request: HttpRequest) =>
			attach(socket, openedAt(request.url) ?? request, registry, service, dropped);
		const httpPeers = createHttpPeerHandler(connect);
		const httpServer = createServer(httpPeers.handle);
		const wss = new WebSocketServer({
			server: httpServer,
			maxPayload: config.maxFrameBytes,
			// A webpage can open a socket to localhost, so browser origins are refused. The token is
			// the real gate; this just keeps a stray tab from even reaching it. Studio has sent no
			// Origin so far, but a roblox.com one is allowed in case a build starts adding it.
			verifyClient: (info: { origin?: string; req: HttpRequest }) => {
				const origin = info.origin;
				if (origin === undefined || ROBLOX_ORIGIN.test(origin)) return mayOpen(info.req.url);
				log(`refused an upgrade from ${info.req.socket.remoteAddress} -- origin ${origin}`);
				return false;
			},
		});

		wss.on("connection", connect);
		wss.on("close", () => {
			httpPeers.closeAll();
			httpServer.close();
		});

		const onBindError = (err: Error) => {
			httpServer.removeListener("error", onBindError);
			wss.removeListener("error", onBindError);
			reject(err);
		};
		httpServer.once("error", onBindError);
		wss.once("error", onBindError);
		httpServer.listen(config.port, config.host, () => {
			log(`bridge listening on ws://${config.host}:${config.port}`);
			httpServer.removeListener("error", onBindError);
			wss.removeListener("error", onBindError);
			httpServer.on("error", (err) => log("bridge error:", err.message));
			wss.on("error", (err) => log("bridge error:", err.message));
			resolve(wss);
		});
	});
}

/** Where a connection comes from: a request to this server, or a playtest DataModel, over its link or a socket of its own. */
type Origin = HttpRequest | LinkedSocket;

function attach(socket: WebSocket, origin: Origin, registry: SessionRegistry, service: ToolService, dropped: DroppedCalls): void {
	let session: Session | undefined;
	let playtest: Playtest | undefined;
	let proxied = false;
	const joiner = new PartJoiner(config.maxMessageBytes);
	let greeted = false;
	const link = origin instanceof LinkedSocket ? origin : undefined;
	const overLink = Object.is(link, socket);

	// Studio links a DataModel seconds before the plugin in it runs, so that one isn't timed.
	const handshakeTimer = overLink ? undefined : setTimeout(() => {
		reject(socket, "no session/hello within the handshake window");
	}, HANDSHAKE_TIMEOUT_MS);

	socket.on("message", (raw) => {
		if (session?.links?.take(raw as Buffer)) return;
		const whole = session || proxied ? joiner.take(raw as Buffer) : raw;
		if (!whole) return;
		let msg: IncomingMessage;
		try {
			msg = JSON.parse(whole.toString());
			if (typeof msg !== "object" || msg === null) throw new Error("not a message");
		} catch {
			reject(socket, "message was not valid JSON");
			return;
		}
		// Every window and session shares this process, so what goes wrong with one message ends with that message.
		receive(msg).catch((err: Error) => {
			log(`a message failed: ${err.stack}`);
			replyError(socket, msg, GizmoErrorCode.InternalError, err.message);
		});
	});

	/** Handles a message in the turn it arrives in, so messages keep their order. */
	const receive = async (msg: IncomingMessage): Promise<void> => {
		if (proxied) {
			if (!isResponse(msg) && msg.method === "bridge/stop") handleStop(socket, msg, registry);
			else await handleProxy(socket, msg, service);
			return;
		}

		if (!session) {
			clearTimeout(handshakeTimer);
			if (greeted) {
				reject(socket, "wait for the session/hello reply");
				return;
			}
			greeted = true;
			await handleHello(socket, msg, registry, dropped, origin, (accepted, test) => {
				if (accepted === "proxy") {
					proxied = true;
					attachProxy(socket, service);
					return;
				}
				session = accepted;
				playtest = test;
				if (accepted.role === "plugin") {
					accepted.links = new LinkedPeers(
						accepted,
						socket,
						(origin as HttpRequest).socket.localPort ?? config.port,
						() => registry.openTest(accepted),
						(linked) => attach(linked as unknown as WebSocket, linked, registry, service, dropped),
					);
				}
			});
			return;
		}

		if (isResponse(msg)) {
			session.handleMessage(msg);
			return;
		}

		if (msg.method === "tool/progress") {
			session.handleProgress(msg.params as ProgressParams);
			return;
		}

		if (msg.method === "tool/cancel") {
			cancelAsked(socket, (msg.params as { id?: unknown })?.id);
			return;
		}

		if (msg.method === "tool/ended") {
			session.cancelled.delete(String((msg.params as { id?: string })?.id));
			return;
		}

		if (msg.method === "place/revision") {
			const revision = (msg.params as RevisionParams)?.revision;
			if (typeof revision === "number") session.revision = revision;
			return;
		}

		if (msg.method === "tools/changed") {
			try {
				registry.updateTools(session, validateToolDefinitions((msg.params as ToolsChangedParams)?.tools));
				replyOk(socket, msg);
			} catch (err) {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, (err as Error).message);
			}
			return;
		}

		if (msg.method.startsWith("ctx/")) {
			handleContext(socket, msg, session, registry);
			return;
		}

		if (msg.method === "test/linked") {
			session.test?.linked();
			return;
		}

		if (msg.method.startsWith("test/")) {
			await handleTest(socket, msg, session, registry);
			return;
		}

		if (msg.method === "bridge/ping") {
			replyOk(socket, msg);
			return;
		}

		if (msg.method === "updates/check") {
			replyOk(socket, msg, await updatesState());
			return;
		}

		if (msg.method === "server/update-apply") {
			const commit = (msg.params as { commit?: unknown } | undefined)?.commit;
			if (session.role !== "plugin" || typeof commit !== "string") {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "update-apply needs the offered commit, from the edit session");
				return;
			}
			applyServerUpdate(commit).then(
				(note) => replyOk(socket, msg, { note }),
				(err: Error) => replyError(socket, msg, GizmoErrorCode.InvalidParams, err.message),
			);
			return;
		}

		if (msg.method === "plugin/update-apply") {
			// Only an authenticated edit session gets here, and only with the sha it was shown.
			const sha = (msg.params as { sha256?: unknown } | undefined)?.sha256;
			if (session.role !== "plugin" || typeof sha !== "string") {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "update-apply needs the offered sha256, from the edit session");
				return;
			}
			try {
				replyOk(socket, msg, { destination: applyPluginUpdate(sha) });
			} catch (err) {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, (err as Error).message);
			}
			return;
		}

		if (msg.method === "post/process") {
			const directive = (msg as JsonRpcRequest).params as Record<string, unknown> | undefined;
			if (!directive || typeof directive !== "object") {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "post/process needs a directive");
				return;
			}
			const refused = refusal(directive, session.role === "plugin");
			if (refused) replyError(socket, msg, GizmoErrorCode.InvalidRequest, refused);
			else replyOk(socket, msg, { outcome: await runPostProcess(directive) });
			return;
		}

		if (msg.method === "tool/invoke") {
			// A notification would have nowhere to put the answer, and the answer is the point.
			if ("id" in msg) await invokeTool(socket, msg as JsonRpcRequest, session, registry);
			return;
		}

		if (msg.method === "source/drift") {
			const map = rojoMap();
			if (!map || map.isEmpty) {
				replyError(
					socket,
					msg,
					GizmoErrorCode.InvalidRequest,
					"this server can't see a Rojo project, so it has nothing to compare Studio against. " +
						"Start it from the project folder, or set GIZMO_PROJECT to the default.project.json.",
				);
				return;
			}
			const scripts = ((msg.params as { scripts?: ScriptHash[] })?.scripts ?? []).filter(
				(entry) => typeof entry?.path === "string" && typeof entry?.hash === "number",
			);
			replyOk(socket, msg, { projectPath: map.projectPath, drift: map.compare(scripts) });
			return;
		}

		if (msg.method === "source/write") {
			// Writes a script's file on disk -- the one Rojo syncs it from -- so an applied fix lands
			// in the repo, not just in Studio. Refuses anything Rojo doesn't manage: that file is
			// someone else's, and Studio is the only copy anyway.
			const map = rojoMap();
			if (!map || map.isEmpty) {
				replyError(socket, msg, GizmoErrorCode.InvalidRequest, "this server can't see a Rojo project, so there's no file to write");
				return;
			}
			const params = (msg.params ?? {}) as { path?: unknown; className?: unknown; source?: unknown };
			if (typeof params.path !== "string" || typeof params.className !== "string" || typeof params.source !== "string") {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "source/write needs path, className and source");
				return;
			}
			const file = map.fileFor(params.path, params.className);
			if (!file) {
				replyError(socket, msg, GizmoErrorCode.InvalidRequest, `Rojo has no file for ${params.path}; it only exists in Studio`);
				return;
			}
			const previous = readFileSync(file, "utf8");
			writeFileSync(file, params.source);
			log(`wrote ${file}`);
			replyOk(socket, msg, { file, previous });
			return;
		}

		if (msg.method === "ledger/read" || msg.method === "ledger/write") {
			const owner = ownerOf(session, (id) => registry.get(id));
			const placeId = owner?.placeId ?? session.placeId;
			const params = (msg.params ?? {}) as { key?: unknown; entry?: unknown };
			if (msg.method === "ledger/read") {
				replyOk(socket, msg, { placeId, entries: readLedger(placeId) });
				return;
			}
			if (typeof params.key !== "string") {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "ledger/write needs a key");
				return;
			}
			// Luau can't put a JSON null in a table, so "no entry" is the delete.
			const entry = params.entry;
			const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
			if (entry !== null && entry !== undefined && record === null) {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "ledger/write entry must be an object, or absent to clear");
				return;
			}
			replyOk(socket, msg, { placeId, ...writeLedger(placeId, params.key, record) });
			return;
		}

		if (msg.method === "session/hello") {
			replyError(socket, msg, GizmoErrorCode.InvalidRequest, "already handshaken");
			return;
		}

		replyError(socket, msg, GizmoErrorCode.MethodNotFound, `unknown method "${msg.method}"`);
	};

	const teardown = (reason: string) => {
		if (!session) return;
		// A DataModel that is gone answers nothing, but one that only lost its connection may be back in a moment.
		if (link?.lost) session.dispose("the playtest DataModel it ran in closed");
		else dropped.hold(session, reason);
		if (session.role !== "plugin") {
			playtest?.leave(session, link?.lost);
			return;
		}
		// An edit session going away takes its playtest with it -- those DataModels die with the
		// Studio window they belong to.
		session.test?.end("the Studio window closed");
		registry.remove(session);
	};

	socket.on("error", (err) => (link ? log(`a playtest's socket errored: ${err.message}`) : teardown(`the Studio connection errored: ${err.message}`)));
	socket.on("close", () => {
		clearTimeout(handshakeTimer);
		// Its answers went to this connection, so whoever asked has been told it is lost.
		cancelAllAsked(socket);
	});
	// A DataModel whose own socket drops says hello again over its link, and until then its calls wait where they are.
	(link ?? socket).on("close", () => {
		teardown("the Studio connection closed");
		if (link && !overLink) socket.close();
	});
}

/** `accept` runs before the reply goes out, so the socket's owner is settled by the time anything follows it. */
async function handleHello(
	socket: WebSocket,
	msg: IncomingMessage,
	registry: SessionRegistry,
	dropped: DroppedCalls,
	origin: Origin,
	accept: (as: Session | "proxy", test?: Playtest) => void,
): Promise<void> {
	if (isResponse(msg) || msg.method !== "session/hello") {
		reject(socket, "the first message must be session/hello");
		return;
	}

	const params = (msg.params ?? {}) as HelloParams;
	if (origin instanceof LinkedSocket) {
		handleLinkedHello(socket, origin, msg, params, registry, dropped, accept);
		return;
	}
	if (!isValidToken(params.token)) {
		log(`rejected a connection from ${origin.socket.remoteAddress} — bad token`);
		replyError(socket, msg, GizmoErrorCode.Unauthorized, "invalid token");
		reject(socket, "invalid token");
		return;
	}

	// Catching a version mismatch here beats letting it surface as baffling behaviour later.
	const version = params.protocolVersion;
	if (typeof version !== "number" || version < MIN_PROTOCOL_VERSION || version > PROTOCOL_VERSION) {
		const detail =
			typeof version === "number"
				? `plugin speaks v${version}, this server speaks v${PROTOCOL_VERSION}` +
					(MIN_PROTOCOL_VERSION < PROTOCOL_VERSION ? ` (v${MIN_PROTOCOL_VERSION} and up)` : "")
				: `params.protocolVersion is missing — send ${PROTOCOL_VERSION}`;
		replyError(socket, msg, GizmoErrorCode.UnsupportedVersion, detail);
		reject(socket, detail);
		return;
	}

	// Another Gizmo process that lost the race for the port. It forwards its MCP client's
	// requests here rather than owning any Studio session.
	if (params.role === "proxy") {
		accept("proxy");
		replyOk(socket, msg, { ...welcome(), keepsNames: true });
		return;
	}

	let tools;
	try {
		for (const field of ["sessionId", "placeId"] as const) {
			if (typeof params[field] !== "string" || params[field].length === 0) {
				throw new Error(`${field} must be a non-empty string`);
			}
		}
		tools = validateToolDefinitions(params.tools ?? []);
	} catch (err) {
		replyError(socket, msg, GizmoErrorCode.InvalidParams, (err as Error).message);
		reject(socket, "malformed session/hello");
		return;
	}

	const session = new Session(
		socket,
		params.sessionId,
		params.placeId,
		params.placeName || params.placeId,
		tools,
	);
	session.remembersCalls = params.remembersCalls === true;
	if (typeof params.revision === "number") {
		session.revision = params.revision;
		session.reportedRevision = params.revision;
	}

	if (typeof params.testId === "string") session.testId = params.testId;

	if (params.role === "server" || params.role === "client") {
		session.alsoClient = params.alsoClient === true;
		session.role = params.role;
		session.linkId = params.linkId;
		welcomePeer(socket, msg, session, registry.attachPeer(session, uptimeOf(params)), accept, () =>
			dropped.giveBack(session));
		return;
	}

	accept(session);
	// Its last connection can still look alive here, and then those calls are this one's to settle.
	const last = registry.get(session.sessionId);
	if (last) dropped.hold(last, "the Studio connection was replaced");
	registry.add(session);
	if (Array.isArray(params.players)) registry.openTest(session).resume(params.players);
	replyOk(socket, msg, { ...welcome(), relay: true });
	catchUp(session, session);
	dropped.giveBack(session);

	// Report, never install: the panel shows what's available and the person decides. The same
	// state answers `updates/check` whenever the panel asks again.
	const state = await updatesState();
	if (socket.readyState !== socket.OPEN) return;
	if (state.server) log(`upstream is ${state.server.commits} commit(s) ahead; reported to ${session.placeName}`);
	if (state.plugin) log(`a different plugin build is bundled (${state.plugin.sha256.slice(0, 12)}); reported to ${session.placeName}`);
	socket.send(JSON.stringify({ jsonrpc: "2.0", method: "updates/state", params: state }));
}

// Whoever connects can't see this process's settings, so it is told how much one message may hold.
const welcome = () => ({ protocolVersion: PROTOCOL_VERSION, maxMessageBytes: config.maxMessageBytes, parts: true, cancelInvoke: true });

function uptimeOf(params: Pick<HelloParams, "uptime">): number {
	return typeof params.uptime === "number" ? params.uptime : 0;
}

function welcomePeer(
	socket: WebSocket,
	msg: IncomingMessage,
	session: Session,
	attached: Attached,
	accept: (as: Session, test: Playtest) => void,
	greeted: () => void,
): void {
	if ("problem" in attached) {
		// NoSession is the refusal a peer retries, since its window may still be reconnecting.
		replyError(socket, msg, attached.retry ? GizmoErrorCode.NoSession : GizmoErrorCode.SessionClosed, attached.problem);
		reject(socket, "unattached playtest peer");
		return;
	}
	if (socket.readyState !== socket.OPEN) {
		attached.test.leave(session);
		return;
	}
	accept(session, attached.test);
	replyOk(socket, msg, {
		...welcome(),
		player: session.player,
		// What a released plugin reads.
		peerIndex: session.role === "server" ? 0 : session.player,
		linkId: attached.owner.sessionId,
		testId: attached.test.id,
		batch: true,
	});
	catchUp(session, attached.owner);
	greeted();
}

/** A DataModel its window vouches for: the token, the place and the tools are the window's, and so is the playtest. */
function handleLinkedHello(
	socket: WebSocket,
	link: LinkedSocket,
	msg: IncomingMessage,
	params: LinkedHello,
	registry: SessionRegistry,
	dropped: DroppedCalls,
	accept: (as: Session, test: Playtest) => void,
): void {
	const { window } = link;
	if (typeof params.sessionId !== "string" || (params.role !== "server" && params.role !== "client")) {
		replyError(socket, msg, GizmoErrorCode.InvalidParams, "a playtest DataModel's hello needs sessionId and role");
		reject(socket, "malformed session/hello");
		return;
	}
	link.withdrawSocket();
	const session = new Session(socket, params.sessionId, window.placeId, window.placeName, window.tools);
	session.remembersCalls = params.remembersCalls === true;
	session.role = params.role;
	session.alsoClient = params.alsoClient === true;
	session.linkId = window.sessionId;
	// It had a socket and lost it, so what that one was asked is this one's to settle.
	if (link.peer) dropped.hold(link.peer, "its own socket dropped");
	if (typeof params.player === "number") session.player = params.player;
	if (typeof params.studioPlayer === "number") session.studioPlayer = params.studioPlayer;
	welcomePeer(socket, msg, session, registry.attachLinked(session, link, uptimeOf(params)), accept, () =>
		dropped.giveBack(session));
}

/**
 * Everything the panel's Updates section shows. The panel says "restart your session" when `running`
 * and `head` differ. A commit alone doesn't make this process old, so `running` is reported as
 * `head` while the build it runs still matches the source.
 */
async function updatesState() {
	const [server, running, head, problem] = await Promise.all([pendingServerUpdate(), runningCommit, headCommit(), gitProblem()]);
	const bundled = pendingPluginUpdate();
	return {
		server: server ?? null,
		plugin: bundled
			? { sha256: bundled.sha256, destination: bundled.destination, fresh: bundled.fresh, bytes: bundled.bytes.length }
			: null,
		running: (runsLatestSource() ? head : running) ?? null,
		head: head ?? null,
		git: problem === undefined,
		gitProblem: problem ?? null,
	};
}

/** The edit session starting, asking about, or reporting the end of its window's playtest — see bridge/playtest.ts. */
async function handleTest(socket: WebSocket, msg: IncomingMessage, window: Session, registry: SessionRegistry): Promise<void> {
	const { method, params } = msg as JsonRpcRequest<{ id?: unknown; reason?: unknown; players?: unknown; clients?: unknown; named?: unknown }>;
	if (window.role !== "plugin") {
		replyError(socket, msg, GizmoErrorCode.InvalidRequest, "only the edit session runs playtests");
		return;
	}
	// Asked in the moment between a test ending and the last of it being gone, the answer is a moment away.
	if (method !== "test/ended") await window.test?.settled();
	const test = window.test?.live ? window.test : undefined;

	switch (method) {
		case "test/start":
			if (test) {
				replyError(socket, msg, GizmoErrorCode.InvalidRequest, `a playtest is already running (${test.describe()})`);
				return;
			}
			{
				const started = registry.beginTest(window, true);
				started.expect(typeof params?.players === "number" ? params.players : 1);
				replyOk(socket, msg, { id: started.id });
			}
			return;
		case "test/ended":
			if (test && params?.id === test.id) {
				test.finish(typeof params.reason === "string" ? params.reason : "the playtest ended");
			}
			replyOk(socket, msg);
			return;
		case "test/status":
			replyOk(socket, msg, { running: test?.describe() });
			return;
		case "test/await":
			if (typeof params?.clients !== "number") {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "test/await needs clients");
				return;
			}
			if (!test) {
				replyOk(socket, msg, { ready: false, reason: window.test?.ended ?? "no playtest is running" });
				return;
			}
			replyOk(socket, msg, { ...await test.ready(params.clients, Array.isArray(params.named) ? params.named : []) });
			return;
		case "test/stop":
			replyOk(socket, msg, { problem: await test?.stop() });
			return;
		default:
			replyError(socket, msg, GizmoErrorCode.MethodNotFound, `unknown method "${method}"`);
	}
}

/**
 * The timeline's shared context. Every DataModel in a playtest reaches it through here, because
 * the socket is the only thing they have in common — see bridge/context.ts.
 */
function publishContext(owner: Session, method: "ctx/set" | "ctx/clear", params: object, except?: Session): void {
	const message = JSON.stringify({ jsonrpc: "2.0", method, params });
	const peers = new Set([owner, owner.peers.server, ...owner.peers.clients]);
	// The writer has the value already, and its reply says where in the order it landed.
	for (const peer of peers) if (peer !== except) peer?.notify(message);
}

/** Whatever a session missed before it connected, so its own copy of the context is always whole. */
function catchUp(session: Session, owner: Session): void {
	for (const { method, params } of owner.context.history()) {
		session.notify(JSON.stringify({ jsonrpc: "2.0", method, params }));
	}
}

function handleContext(
	socket: WebSocket,
	msg: IncomingMessage,
	caller: Session,
	registry: SessionRegistry,
): void {
	const owner = ownerOf(caller, (id) => registry.get(id));
	if (!owner) {
		replyError(socket, msg, GizmoErrorCode.NoSession, "no edit session holding a context");
		return;
	}

	const params = ((msg as JsonRpcRequest).params ?? {}) as {
		key?: string;
		value?: unknown;
		from?: string;
		at?: number;
		text?: string;
	};
	const context = owner.context;

	switch ((msg as JsonRpcRequest).method) {
		case "ctx/set":
			if (typeof params.key !== "string") {
				replyError(socket, msg, GizmoErrorCode.InvalidParams, "ctx/set needs a key");
				return;
			}
			const seq = context.set(params.key, params.value, params.from ?? caller.role, params.at ?? 0);
			publishContext(owner, "ctx/set", { key: params.key, value: params.value, seq }, caller);
			replyOk(socket, msg, { seq });
			return;
		case "ctx/get":
			replyOk(socket, msg, { value: typeof params.key === "string" ? context.get(params.key) : undefined });
			return;
		case "ctx/note":
			if (typeof params.text === "string") context.note(params.text);
			replyOk(socket, msg);
			return;
		case "ctx/clear":
			publishContext(owner, "ctx/clear", { seq: context.clear() });
			replyOk(socket, msg);
			return;
		case "ctx/snapshot":
			replyOk(socket, msg, context.snapshot());
			return;
		default:
			replyError(socket, msg, GizmoErrorCode.MethodNotFound, `unknown context method "${(msg as JsonRpcRequest).method}"`);
	}
}

/** How deep a tool calling a tool calling a tool is allowed to go before it's a loop. */
const MAX_INVOKE_DEPTH = 4;

/**
 * A tool asking the server to run another tool. This is what makes a timeline able to do more than
 * one thing: an event in a client DataModel can call get_tree, or run_luau against the server, and
 * read the answer in the same snippet.
 */
async function invokeTool(
	socket: WebSocket,
	msg: JsonRpcRequest,
	caller: Session,
	registry: SessionRegistry,
): Promise<void> {
	const params = (msg.params ?? {}) as { name?: string; arguments?: unknown; depth?: number; remainingMs?: number; fromGame?: unknown };
	const depth = typeof params.depth === "number" ? params.depth : 0;
	if (depth >= MAX_INVOKE_DEPTH) {
		replyError(socket, msg, GizmoErrorCode.InvalidRequest, `tools are ${depth} deep — this is a loop`);
		return;
	}

	const owner = ownerOf(caller, (id) => registry.get(id));
	if (!owner) {
		replyError(socket, msg, GizmoErrorCode.NoSession, "this session has no edit session to resolve tools against");
		return;
	}
	if (typeof params.name !== "string" || !owner.getTool(params.name)) {
		replyError(socket, msg, GizmoErrorCode.InvalidParams, `no tool named "${String(params.name)}"`);
		return;
	}

	const { name } = params;
	const asked = (params.arguments ?? {}) as Record<string, unknown>;
	const args = params.fromGame === true ? withoutInternals(asked) : asked;
	if (params.fromGame === true && !gameMayCall(owner.getTool(name)!, args)) {
		replyError(
			socket,
			msg,
			GizmoErrorCode.InvalidRequest,
			`code in the running game's VM can't call ${name}${name === "run_luau" ? " in Studio's edit session or in a plugin's VM" : ""}, because the game's own scripts run there too. ` +
				"Call it from a plugin context, or return a value and act on it there",
		);
		return;
	}
	if (name === "upload_image" && (args.apiKey !== undefined || caller.role !== "plugin")) {
		replyError(socket, msg, GizmoErrorCode.InvalidRequest, "Luau can't set the API key, and only the edit session can upload; call upload_image itself");
		return;
	}
	try {
		// Through the same finishing pass as a direct MCP call, so a snippet that draws a Canvas
		// gets the PNG written whichever side asked for the tool.
		const reply = await whileAsked(socket, msg.id, params.remainingMs, async (limits) => {
			const { target, problem } = await routeFor(owner, args, limits.signal);
			if (!target) throw new Error(problem ?? "the Studio window's connection dropped, so it didn't run");
			return callWithLibs(owner, target, name, { ...args, __depth: depth + 1 }, undefined, limits);
		});
		replyOk(socket, msg, { result: await settle(name, reply) });
	} catch (err) {
		// A call that ends without an answer is ordinary, unlike what the connection's own catch is for.
		replyError(socket, msg, GizmoErrorCode.InternalError, (err as Error).message);
	}
}

/** Any script of the game can end up speaking with that VM's voice, so it gets no further than such a script already is. */
function gameMayCall(tool: ToolDefinition, args: Record<string, unknown>): boolean {
	if (tool.name === "run_luau") return (args.context === "server" || args.context === "client") && args.vm !== "plugin";
	return tool.tags?.readOnly === true;
}

/** Arguments between our own parts, like the `_libs` that every later snippet would run. `_quiet` only skips a wait. */
function withoutInternals(args: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(args).filter(([key]) => !key.startsWith("_") || key === "_quiet"));
}

/** The calls each connection asked for, by request id, to end them when their caller does. */
const askedOver = new WeakMap<WebSocket, Map<unknown, RequestLimits>>();

/** Runs what `request` asks for until it's done, its time is over, it is cancelled or its connection closes. */
async function whileAsked<T>(socket: WebSocket, id: unknown, remainingMs: unknown, run: (limits: RequestLimits) => Promise<T>): Promise<T> {
	const running = askedOver.get(socket) ?? new Map<unknown, RequestLimits>();
	askedOver.set(socket, running);
	const limits = new RequestLimits(undefined, typeof remainingMs === "number" ? remainingMs : undefined);
	running.set(id, limits);
	try {
		return await run(limits);
	} finally {
		running.delete(id);
		limits.close();
	}
}

function cancelAsked(socket: WebSocket, id: unknown): void {
	askedOver.get(socket)?.get(id)?.cancel();
}

function cancelAllAsked(socket: WebSocket): void {
	for (const limits of askedOver.get(socket)?.values() ?? []) limits.cancel();
}

function attachProxy(socket: WebSocket, service: ToolService): void {
	const changed = () => socket.send(JSON.stringify({ jsonrpc: "2.0", method: "proxy/changed" }));
	service.onChanged(changed);
	socket.on("close", () => {
		service.offChanged(changed);
	});
	log("a proxy attached");
}

/** Only the detached bridge can stop on request. One that lives inside a session ends with that session. */
function handleStop(socket: WebSocket, msg: IncomingMessage, registry: SessionRegistry): void {
	if (registry.listenerCount("stop") === 0) {
		replyError(socket, msg, GizmoErrorCode.InvalidRequest, "the bridge runs inside an agent's session; close that session");
		return;
	}
	registry.emit("stop", socket);
}

/** The MCP surface, over the socket, for a proxy. Progress goes back tagged with the request id. */
async function handleProxy(socket: WebSocket, msg: IncomingMessage, service: ToolService): Promise<void> {
	if (isResponse(msg)) return;
	const request = msg as JsonRpcRequest<{ id?: number; name?: string; arguments?: Record<string, unknown>; remainingMs?: number; asked?: AskedCall }>;

	if (request.method === "proxy/list") {
		replyOk(socket, request, { tools: await service.list() });
		return;
	}
	if (request.method === "proxy/cancel") {
		cancelAsked(socket, request.params?.id);
		return;
	}
	if (request.method === "proxy/call" && request.id !== undefined) {
		const { name, arguments: args, remainingMs, asked } = request.params ?? {};
		const onProgress = (update: ProgressUpdate) =>
			socket.send(JSON.stringify({ jsonrpc: "2.0", method: "proxy/progress", params: { id: request.id, ...update } }));
		const result = await whileAsked(socket, request.id, remainingMs, (limits) => service.call(String(name), args ?? {}, onProgress, limits, asked));
		replyOk(socket, request, { result });
		return;
	}
	replyError(socket, msg, GizmoErrorCode.MethodNotFound, `unknown method "${request.method}"`);
}

function replyOk(socket: WebSocket, msg: IncomingMessage, extra: Record<string, unknown> = {}): void {
	const id = (msg as JsonRpcRequest).id;
	if (id === undefined) return;
	socket.send(JSON.stringify({ jsonrpc: "2.0", id, result: { ok: true, ...extra } }));
}

function replyError(socket: WebSocket, msg: IncomingMessage, code: GizmoErrorCode, message: string): void {
	const id = (msg as JsonRpcRequest).id;
	if (id === undefined || isResponse(msg)) return;
	socket.send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
}

function reject(socket: WebSocket, reason: string): void {
	log(`closing a connection: ${reason}`);
	socket.close(GizmoCloseCode.PolicyViolation, reason);
}
