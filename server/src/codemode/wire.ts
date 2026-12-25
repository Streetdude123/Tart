/**
 * How a value leaves the sandbox. JSON alone loses undefined, NaN, bigints and cycles, and can't say
 * which objects are replies this server built, so those travel as `{"$": kind, ...}`.
 */

import type { Reply } from "./thread.js";

/** A reply the server built. `reply` is what a tart.* call resolves to; `snippet` is what run_luau says about its Luau. */
export class Envelope {
	constructor(
		readonly kind: "reply" | "snippet",
		readonly fields: Record<string, unknown>,
	) {}
}

/** Something with no value to print, such as a function. */
export class Unprintable {
	constructor(readonly label: string) {}
}

export interface Unpacked {
	value: unknown;
	/** Indices of the images the value holds, in the order they appear. */
	images: number[];
	/** The replies in it that the script never looked into, by the ids they have in the text. */
	replies: Map<number, Reply>;
}

/**
 * Runs inside the sandbox: `pack(value, waiting)` gives plain JSON data, and lists the promises it met in `waiting`.
 * What is plain already is passed on as it is, since copying a large reply would cost more than fetching it did.
 */
export const PACK_JS = `
const envelopes = new WeakMap();
const handles = new WeakMap();
const settled = new Map();
/** Gives a reply's id while the script hasn't looked into it. */
const unopened = new WeakMap();
const IMAGE = Symbol("image");
const label = (text) => ({ $: "unprintable", v: text });

function packItems(items, waiting, parents) {
	let copy;
	parents.push(items);
	for (let index = 0; index < items.length; index++) {
		const packed = pack(items[index], waiting, parents);
		if (packed !== items[index]) (copy ??= [...items])[index] = packed;
	}
	parents.pop();
	return copy ?? items;
}

function pack(value, waiting, parents = []) {
	switch (typeof value) {
		case "number":
			return Number.isFinite(value) && !Object.is(value, -0) ? value : { $: "number", v: Object.is(value, -0) ? "-0" : String(value) };
		case "undefined": return { $: "undefined" };
		case "bigint": return { $: "bigint", v: String(value) };
		case "symbol": return label("symbol");
		case "function": return label("function" + (value.name ? " " + value.name : ""));
		case "object": break;
		default: return value;
	}
	if (value === null) return null;
	if (Array.isArray(value) && !parents.includes(value)) return packItems(value, waiting, parents);
	if (handles.has(value)) return label(handles.get(value));
	if (parents.includes(value)) return label("circular");
	if (value instanceof Promise) {
		if (settled.has(value)) return pack(settled.get(value), waiting, parents);
		waiting.push(value);
		return label("promise, not awaited");
	}
	const id = unopened.get(value)?.();
	if (id !== undefined) return { $: "unopened", v: id };
	if (value instanceof Error) return label(String(value));
	if (typeof value.toJSON === "function") return pack(value.toJSON(), waiting, [...parents, value]);
	if (value instanceof Map) return { $: "map", v: packItems([...value], waiting, [...parents, value]) };
	if (value instanceof Set) return { $: "set", v: packItems([...value], waiting, [...parents, value]) };

	let changed;
	parents.push(value);
	for (const key of Object.keys(value)) {
		const item = value[key];
		const packed = pack(item, waiting, parents);
		if (packed !== item) (changed ??= new Map()).set(key, packed);
	}
	parents.pop();
	const fields = changed ? Object.fromEntries(Object.keys(value).map((key) => [key, changed.has(key) ? changed.get(key) : value[key]])) : value;
	if (envelopes.has(value)) return { $: envelopes.get(value), v: fields };
	if (value[IMAGE] !== undefined) return { $: "image", v: fields, index: value[IMAGE] };
	return Object.hasOwn(fields, "$") ? { $: "object", v: fields } : fields;
}
`;

type Tagged = { $: string; v?: unknown; index?: number };

/** A reply in the form it has when a script returns it. */
export function asReply(kind: "reply" | "snippet", fields: Record<string, unknown>): Envelope {
	return new Envelope("reply", kind === "snippet" ? { ...fields, data: new Envelope("snippet", fields.data as Record<string, unknown>) } : fields);
}

export function unpack(json: string, unopened: ReadonlyMap<number, Reply>): Unpacked {
	const images = new Set<number>();
	const replies = new Map<number, Reply>();
	const wire = JSON.parse(json) as unknown;
	// Nearly every value is plain JSON already.
	if (!json.includes('"$":')) return { value: wire, images: [], replies };

	// In place, because the tree was parsed just now and belongs to nobody else.
	const mapItems = (items: unknown[]) => {
		for (let index = 0; index < items.length; index++) items[index] = revive(items[index]);
		return items;
	};
	const mapFields = (fields: object) => {
		for (const [key, item] of Object.entries(fields)) {
			const revived = revive(item);
			// Assigning to `__proto__` would change what the object is instead.
			if (revived !== item) Object.defineProperty(fields, key, { value: revived, enumerable: true, configurable: true, writable: true });
		}
		return fields as Record<string, unknown>;
	};
	const revive = (node: unknown): unknown => {
		if (typeof node !== "object" || node === null) return node;
		if (Array.isArray(node)) return mapItems(node);
		if (!Object.hasOwn(node, "$")) return mapFields(node);
		const { $: kind, v, index } = node as Tagged;
		switch (kind) {
			case "undefined":
				return undefined;
			case "number":
				return Number(v);
			case "bigint":
				return BigInt(v as string);
			case "map":
				return new Map(mapItems(v as unknown[]) as [unknown, unknown][]);
			case "set":
				return new Set(mapItems(v as unknown[]));
			case "reply":
			case "snippet":
				return new Envelope(kind, mapFields(v as object));
			case "unopened": {
				const reply = unopened.get(v as number)!;
				replies.set(v as number, reply);
				const fields = JSON.parse(reply.json) as Record<string, unknown>;
				for (const image of (fields.images as { index: number }[] | undefined) ?? []) images.add(image.index);
				return asReply(reply.kind === "snippet" ? "snippet" : "reply", fields);
			}
			case "image":
				images.add(index!);
				return mapFields(v as object);
			case "object":
				return mapFields(v as object);
			default:
				return new Unprintable(String(v));
		}
	};
	const value = revive(wire);
	return { value, images: [...images], replies };
}
