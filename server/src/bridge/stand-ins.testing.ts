import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import { Manifest } from "../manifest.js";
import type { ToolDefinition, ToolResult } from "../protocol.js";
import { LinkedPeers, type LinkedSocket } from "./links.js";
import { peerFrame } from "./peer-frames.js";
import { SessionRegistry } from "./registry.js";
import { Session } from "./session.js";

export type FakeSocket = WebSocket & { readyState: number; sent: string[] };

/** An open socket that keeps what it is sent, and hands it to `hear`. */
export function fakeSocket(hear: (text: string) => void = () => {}): FakeSocket {
	const sent: string[] = [];
	const send = (text: string) => {
		sent.push(text);
		hear(text);
	};
	return Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, sent, send, close() {}, terminate() {} }) as unknown as FakeSocket;
}

export function openSession(id: string, socket: WebSocket = fakeSocket(), tools: ToolDefinition[] = []): Session {
	return new Session(socket, id, id, id, tools);
}

/** One with these tools that answers every call. */
export function openAnswering(id: string, tools: string[], answer: (call: { name: string; arguments: Record<string, unknown> }) => ToolResult): Session {
	const hear = (text: string) => {
		const { id: call, method, params } = JSON.parse(text);
		if (method !== "tool/call") return;
		const { job, ...result } = answer(params);
		queueMicrotask(() => session.handleReply({ jsonrpc: "2.0", id: call, result, job }));
	};
	const session = openSession(id, fakeSocket(hear), tools.map((name) => ({ name, description: name, inputSchema: { type: "object" } })));
	return session;
}

class UnsavedManifest extends Manifest {
	protected override save(): void {}
}

export function openRegistry(...sessions: Session[]): SessionRegistry {
	const registry = new SessionRegistry(new UnsavedManifest());
	for (const session of sessions) registry.add(session);
	return registry;
}

/** The playtest DataModels that `window` relays for over `socket`. `attach` gets each as it is linked, before anyone else has it. */
export function relayFor(window: Session, socket: WebSocket = fakeSocket(), port = 1, attach: (link: LinkedSocket) => void = () => {}) {
	const links = new Map<number, LinkedSocket>();
	const peers = new LinkedPeers(window, socket, port, (link) => {
		links.set(link.number, link);
		attach(link);
	});
	window.links = peers;
	return { links, hear: (number: number, body: string) => peers.take(Buffer.from(peerFrame(number, body))) };
}
