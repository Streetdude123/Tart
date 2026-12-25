import { readPlace, type Item } from "./place-reader.js";

/** From a service down. The class tells a script from the folder it became. */
export type Step = readonly [name: string, className: string];

/** All of a script that a test can tell. Only `source` is there for a script with nothing else set. */
export interface ScriptState {
	source: string;
	/** Its Enum.RunContext's number. */
	runContext?: number;
	disabled?: boolean;
}

/** A script or a folder that a window has to get, change or lose. A folder's state is `{}`. */
export interface Change {
	path: Step[];
	/** Absent when it's gone. */
	to?: ScriptState | Record<string, never>;
	/** What Tart may have left there. Anything else is somebody's work. */
	from: (ScriptState | Record<string, never>)[];
}

export interface Changes {
	/** Parents before their children. */
	scripts: Change[];
	/** What else differs from what the window was opened with, by path. */
	others: string[];
}

const SCRIPTS = new Set(["Script", "LocalScript", "ModuleScript"]);
const OF_A_SCRIPT = new Set(["Source", "RunContext", "Disabled"]);
/** Studio makes these up anew. */
const NOBODYS = new Set(["UniqueId", "HistoryId", "ScriptGuid"]);

type Value = string | Item | undefined;
type Place = Map<string, Item>;

/** Nothing set, however the file says so: a column is written for a whole class as soon as one of it needs it. */
const isBlank = (value: Value) => value === undefined || (typeof value === "string" && /^\0*$/.test(value));

const pathOf = (item: Item): Step[] => [...(item.parent ? pathOf(item.parent) : []), [item.name, item.className]];
const nameOf = (item: Item): string => pathOf(item).map(([name]) => name).join(".");

/** The instances of a file by where they are. Of several with one name and class each is told by its turn. */
class Keys {
	readonly items: Place = new Map();
	private readonly keys = new Map<Item, string>();

	constructor(items: readonly Item[]) {
		const taken = new Map<string, number>();
		const keyOf = (item: Item): string => {
			const known = this.keys.get(item);
			if (known !== undefined) return known;
			const key = `${item.parent ? keyOf(item.parent) : ""}/${JSON.stringify([item.name, item.className])}`;
			const turn = (taken.get(key) ?? 0) + 1;
			taken.set(key, turn);
			const own = turn === 1 ? key : `${key}#${turn}`;
			this.keys.set(item, own);
			this.items.set(own, item);
			return own;
		};
		for (const item of items) keyOf(item);
	}

	of(item: Item): string | undefined {
		return this.keys.get(item);
	}
}

function stateOf(item: Item): ScriptState | Record<string, never> {
	if (!SCRIPTS.has(item.className)) return {};
	const [source, runContext, disabled] = ["Source", "RunContext", "Disabled"].map((name) => Buffer.from((item.properties.get(name) as string | undefined) ?? "", "latin1"));
	return {
		source: source!.toString(),
		...(runContext!.length === 4 && runContext!.readUInt32BE() > 0 && { runContext: runContext!.readUInt32BE() }),
		...(disabled![0] === 1 && { disabled: true }),
	};
}

/** The properties that differ between an instance and what it was. */
function differing(was: Item, is: Item, before: Keys, after: Keys): string[] {
	return [...new Set([...was.properties.keys(), ...is.properties.keys()])].filter((name) => {
		if (NOBODYS.has(name)) return false;
		const [old, now] = [was.properties.get(name), is.properties.get(name)];
		if (typeof old === "object" || typeof now === "object") return (typeof old === "object" ? before.of(old) : undefined) !== (typeof now === "object" ? after.of(now) : undefined);
		return old !== now && !(isBlank(old) && isBlank(now));
	});
}

/** Whether Tart can make such an instance, or take it away: with nothing set that it wouldn't carry over. */
function isPlain(item: Item): boolean {
	const isScript = SCRIPTS.has(item.className);
	if (!isScript && item.className !== "Folder") return false;
	return [...item.properties].every(([name, value]) => name === "Name" || NOBODYS.has(name) || (isScript && OF_A_SCRIPT.has(name)) || isBlank(value));
}

/** What has to be done to a window that was opened with `opened`, and may have been brought up to `played` since, for it to be as `now`. */
export function changesBetween(opened: readonly Item[], played: readonly Item[] | undefined, now: readonly Item[]): Changes {
	const after = new Keys(now);
	const before = [opened, ...(played ? [played] : [])].map((items) => new Keys(items));
	const scripts = new Map<string, Change>();
	const others = new Set<string>();

	const note = (key: string, item: Item) => {
		if (scripts.has(key)) return;
		const from = before.flatMap(({ items }) => items.get(key) ?? []).map(stateOf);
		const next = after.items.get(key);
		scripts.set(key, { path: pathOf(item), from, ...(next && { to: stateOf(next) }) });
	};
	for (const [index, was] of before.entries()) {
		const sayOther = (what: string) => {
			// What was only in the window for a while is nothing that it lacks.
			if (index === 0) others.add(what);
		};
		/** Added or gone. What Tart can't carry over is named once, for all that is in it. */
		const lone = (key: string, item: Item, here: Keys, there: Keys) => {
			for (let { parent } = item; parent; { parent } = parent) if (!there.items.has(here.of(parent)!) && !isPlain(parent)) return;
			if (item.parent && isPlain(item)) note(key, item);
			else sayOther(nameOf(item));
		};
		for (const [key, item] of was.items) if (!after.items.has(key)) lone(key, item, was, after);
		for (const [key, item] of after.items) {
			const old = was.items.get(key);
			if (!old) {
				lone(key, item, after, was);
				continue;
			}
			const changed = differing(old, item, was, after);
			if (changed.length === 0) continue;
			const rest = SCRIPTS.has(item.className) ? changed.filter((name) => !OF_A_SCRIPT.has(name)) : changed;
			if (rest.length < changed.length) note(key, item);
			if (rest.length > 0) sayOther(`${nameOf(item)} (${rest.slice(0, 3).join(", ")})`);
		}
	}
	return { scripts: [...scripts.values()].sort((a, b) => a.path.length - b.path.length), others: [...others] };
}

export function changesIn(opened: string, played: string | undefined, now: string): Changes {
	return changesBetween(readPlace(opened), played === undefined ? undefined : readPlace(played), readPlace(now));
}
