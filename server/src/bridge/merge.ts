/** What two sides made of one table since both had it, put together. */

import { isDeepStrictEqual } from "node:util";

type Fields = Record<string, unknown>;

export interface Clash {
	path: string;
	kept: string;
	lost: string;
}

const MOST_SHOWN = 80;

const show = (value: unknown): string => {
	const text = value === undefined ? "nil" : JSON.stringify(value);
	return text.length > MOST_SHOWN ? `${text.slice(0, MOST_SHOWN)}...` : text;
};

/** An empty Luau table is a list in JSON, whatever it was going to be. */
const isEmpty = (value: unknown): boolean => Array.isArray(value) && value.length === 0;
const isList = (value: unknown): value is unknown[] => Array.isArray(value);
const asFields = (value: unknown): Fields | undefined => (isEmpty(value) ? {} : typeof value === "object" && value !== null && !isList(value) ? (value as Fields) : undefined);
const isSame = (one: unknown, other: unknown): boolean => isDeepStrictEqual(one, other);
const startsWith = (list: unknown[], start: unknown[]): boolean => list.length >= start.length && start.every((item, index) => isSame(item, list[index]));

/** `mine` with what `theirs` has that `was` hadn't. Where both changed one thing, mine stays and a clash says so. */
export function mergeChange(was: unknown, mine: unknown, theirs: unknown, path: string): { value: unknown; isMerged: boolean; clashes: Clash[] } {
	const clashes: Clash[] = [];
	const merge = (was: unknown, mine: unknown, theirs: unknown, path: string): unknown => {
		if (isSame(was, theirs)) return mine;
		if (isSame(was, mine)) return theirs;
		if (isList(was) && isList(mine) && isList(theirs)) {
			if (startsWith(mine, was)) return [...theirs, ...mine.slice(was.length)];
			if (startsWith(theirs, was)) return [...mine, ...theirs.slice(was.length)];
		} else {
			const [before, own, other] = [asFields(was) ?? {}, asFields(mine), asFields(theirs)];
			if (own && other) {
				const all = Object.keys({ ...own, ...other });
				const merged = all.map((key): [string, unknown] => [key, merge(before[key], own[key], other[key], `${path}.${key}`)]);
				return Object.fromEntries(merged.filter(([, value]) => value !== undefined));
			}
		}
		// Two that count up from the same number are one short, though they agree.
		if (typeof mine === "number" || !isSame(mine, theirs)) clashes.push({ path, kept: show(mine), lost: show(theirs) });
		return mine;
	};
	const value = merge(was, mine, theirs, path);
	return { value, isMerged: !isSame(value, mine), clashes };
}
