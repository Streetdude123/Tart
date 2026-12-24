/**
 * What an edit window's connection carries for the playtest DataModels it relays for, each frame as `peer <number> <body>`.
 * src/plugin/Bridge/PeerFrames.luau is the plugin's copy, and test-studio-sim.mjs holds the two together.
 */
const PREFIX = "peer ";
const READY = /^ready\b(?: ([\w-]{36})(?: (\d+))?$)?/;
const SOCKET = /^socket (\S+)$/;
/** Longer than any body but a payload. */
const LONGEST = 200;
const JSON_START = "{".charCodeAt(0);

/** The bodies with a meaning of their own. Any other is a payload: a frame of the DataModel's own conversation. */
export const say = {
	/** Studio linked it. */
	opened: "+",
	/** It is gone, or the server is done with it. */
	gone: "-",
	/** Its plugin has heard its window: the playtest it is part of, and which client of that one it is, if it is one. */
	ready: (test: string, player?: number) => `ready ${test}${player === undefined ? "" : ` ${player}`}`,
	/** Where it may open a socket of its own. */
	socket: (url: string) => `socket ${url}`,
	/** The last over the link from that side: the rest goes over the socket it opened. */
	moved: "moved",
	/** Its plugin gave up on the socket it was offered. */
	stay: "stay",
} as const;

/** The first frame over a socket that takes over from a link which has already said hello. */
export const CARRY = "carry";

type Said =
	| { kind: "opened" | "gone" | "moved" | "stay" | "payload" }
	/** Without `test` when it couldn't be read. */
	| { kind: "ready"; test?: string; player?: number }
	| { kind: "socket"; url: string };

export type PeerFrame = Said & { number: number; body: Buffer };

/** `body` is one of `say`, or a payload. */
export const peerFrame = (number: number, body: string): string => `${PREFIX}${number} ${body}`;

/** Nothing for a frame of the window's own. */
export function readPeerFrame(raw: Buffer | string): PeerFrame | undefined {
	const frame = typeof raw === "string" ? Buffer.from(raw) : raw;
	if (frame.toString("latin1", 0, PREFIX.length) !== PREFIX) return undefined;
	// Without a second space this reads 0, which no window calls a DataModel.
	const space = frame.indexOf(" ", PREFIX.length);
	const number = Number(frame.toString("latin1", PREFIX.length, space));
	const body = frame.subarray(space + 1);
	return { number, body, ...meaningOf(body) };
}

function meaningOf(body: Buffer): Said {
	if (body.length > LONGEST || body[0] === JSON_START) return { kind: "payload" };
	const text = body.toString("latin1");
	for (const kind of ["opened", "gone", "moved", "stay"] as const) if (text === say[kind]) return { kind };
	const ready = READY.exec(text);
	if (ready) return { kind: "ready", test: ready[1], player: ready[2] === undefined ? undefined : Number(ready[2]) };
	const url = SOCKET.exec(text)?.[1];
	return url === undefined ? { kind: "payload" } : { kind: "socket", url };
}
