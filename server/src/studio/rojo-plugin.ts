// Rojo's plugin has no way in for other plugins, so Tart puts one ahead of its start script: src/rojo/Door.luau. The rest of the file stays as it is, byte for byte.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config, log } from "../config.js";
import { pluginsFolder } from "../plugin-update.js";
import { HEADER_BYTES, Reader, unpack } from "./place-reader.js";

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src", "rojo", "Door.luau");
/** In the state folder: the door somebody has let Tart put in. */
const APPROVED = "rojo-door";
const ENDS = "-- tart:door ends\n";
const STARTS = /^-- tart:door (\w+)\n/;
/** Only Rojo's own start script has it. */
const IS_START = "require(script.App)";

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const door = () => readFileSync(SOURCE, "utf8").replaceAll("\r\n", "\n");
export const doorHash = () => hashOf(door());

/** Rojo's start script in the bytes of its plugin: what it says, and those bytes with other words in its place. */
function startScript(bytes: Buffer): { source: string; saying: (source: string) => Buffer } | undefined {
	const file = new Reader(bytes);
	if (file.take(HEADER_BYTES).toString("latin1", 0, 8) !== "<roblox!") return undefined;
	for (;;) {
		const from = file.at;
		const name = file.take(4).toString("latin1");
		const [packed, size] = [file.size(), file.size()];
		file.take(4);
		const body = file.take(packed || size);
		if (name === "END\0") return undefined;
		if (name !== "PROP") continue;
		const chunk = new Reader(packed === 0 ? body : unpack(body, size));
		chunk.size();
		if (chunk.string().toString() !== "Source") continue;
		chunk.byte();
		const head = chunk.bytes.subarray(0, chunk.at);
		const sources: Buffer[] = [];
		while (chunk.at < chunk.bytes.length) sources.push(chunk.string());
		const index = sources.findIndex((source) => source.includes(IS_START));
		if (index < 0) continue;
		return {
			source: sources[index]!.toString(),
			saying(source) {
				const all = sources.map((each, at) => (at === index ? Buffer.from(source) : each)).flatMap((each) => {
					const length = Buffer.alloc(4);
					length.writeUInt32LE(each.length);
					return [length, each];
				});
				const next = Buffer.concat([head, ...all]);
				const start = Buffer.alloc(16);
				start.write("PROP", "latin1");
				// Packed size 0 is how the format says that it isn't.
				start.writeUInt32LE(next.length, 8);
				return Buffer.concat([bytes.subarray(0, from), start, next, bytes.subarray(file.at)]);
			},
		};
	}
}

/** Rojo's plugin with the door in it, in place of any older one. */
export function withDoor(bytes: Buffer): Buffer {
	const start = startScript(bytes);
	if (!start) throw new Error("it isn't the Rojo plugin that Tart knows");
	const own = STARTS.test(start.source) ? start.source.slice(start.source.indexOf(ENDS) + ENDS.length) : start.source;
	return start.saying(`-- tart:door ${doorHash()}\n${door()}${ENDS}${own}`);
}

export interface RojoPlugin {
	path: string;
	/** Of the door that is in it. */
	door?: string;
}

/** The Rojo plugin in Studio's folder, if there is one that Tart can put a door in. */
export function findRojoPlugin(): RojoPlugin | undefined {
	const folder = pluginsFolder();
	if (!existsSync(folder)) return undefined;
	for (const name of readdirSync(folder).filter((name) => /rojo.*\.rbxm$/i.test(name))) {
		const path = join(folder, name);
		try {
			const start = startScript(readFileSync(path));
			if (start) return { path, door: STARTS.exec(start.source)?.[1] };
		} catch (err) {
			log(`couldn't read ${path}: ${(err as Error).message}`);
		}
	}
	return undefined;
}

export interface DoorOffer {
	sha256: string;
	destination: string;
}

/** What the panel offers to put into Rojo's plugin: nothing when it is in, or when there is no such plugin. */
export function pendingDoor(): DoorOffer | undefined {
	const rojo = findRojoPlugin();
	if (!rojo) return undefined;
	const sha256 = doorHash();
	return rojo.door === sha256 ? undefined : { sha256, destination: rojo.path };
}

function install({ destination }: DoorOffer): void {
	const staged = `${destination}.${process.pid}.tmp`;
	writeFileSync(staged, withDoor(readFileSync(destination)));
	renameSync(staged, destination);
	log(`put Tart's way in into ${destination}`);
}

/** As with Tart's own plugin, only a person lets it be written, and only what they were shown. */
export function applyDoor(approvedSha: string): string {
	const offer = pendingDoor();
	if (!offer) throw new Error("nothing to add -- Rojo's plugin has it, or isn't installed");
	if (offer.sha256 !== approvedSha) throw new Error("what goes into Rojo's plugin changed since it was offered; check again and approve the new one");
	install(offer);
	mkdirSync(config.stateDir, { recursive: true });
	writeFileSync(join(config.stateDir, APPROVED), approvedSha);
	return offer.destination;
}

/** Rojo's own updates write its plugin anew. Puts back the very door that was approved, and returns whether it did. */
export function restoreDoor(): boolean {
	const offer = pendingDoor();
	const file = join(config.stateDir, APPROVED);
	if (!offer || !existsSync(file) || readFileSync(file, "utf8") !== offer.sha256) return false;
	install(offer);
	return true;
}
