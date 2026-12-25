// The harbor the tasks are asked about: built the same way before every run, read back after it.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMPARING } from "../live/build.mjs";
import { TRYING } from "./products.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GAME = join(HERE, "game");
const LUAU_SECONDS = 30;

const asLuau = (name, value) => `local ${name} = game:GetService("HttpService"):JSONDecode([==[${JSON.stringify(value)}]==]);`;
const file = (name) => readFileSync(join(HERE, name), "utf8");

let game;

/** Every script and remote of the game, from its Rojo project, with where it goes. */
export function gameScripts(endpoint) {
	game ??= readGame();
	return game.map((script) => ({ ...script, source: script.source?.replace("@@ENDPOINT@@", endpoint) }));
}

function readGame() {
	const map = JSON.parse(execFileSync("rojo", ["sourcemap", join(GAME, "default.project.json"), "--include-non-scripts"], { encoding: "utf8" }));
	const found = [];
	const visit = (node, path) => {
		for (const child of node.children ?? []) {
			const own = [...path, child.name];
			const source = child.filePaths?.find((name) => name.endsWith(".luau"));
			if (source) found.push({ path: own, className: child.className, source: readFileSync(join(GAME, source), "utf8").replaceAll("\r\n", "\n") });
			else if (path.length > 0 && !child.children) found.push({ path: own, className: child.className });
			visit(child, own);
		}
	};
	visit(map, []);
	return found;
}

export class Place {
	#studio;
	#sink;

	/** `studio` is always this repo's build, whichever product is being tried. */
	constructor(studio, sink) {
		this.#studio = studio;
		this.#sink = sink;
	}

	/** Builds the place anew for `product`, with what the task adds to it, and gives back what it then holds. */
	async reset(product, setup) {
		await this.#studio.luau(`${asLuau("SCRIPTS", gameScripts(this.#sink.url))}${file("reset.luau")}`, { timeoutSeconds: LUAU_SECONDS });
		// The original's plugin runs in playtests only while the place says so.
		await this.#studio.luau(`workspace:SetAttribute("${COMPARING}", ${product === "original" ? "true" : "nil"}) workspace:SetAttribute("${TRYING}", "${product}")`);
		if (setup) await this.#studio.luau(`${asLuau("ARGS", setup[1])}${file(join("setups", `${setup[0]}.luau`))}`, { timeoutSeconds: LUAU_SECONDS });
		this.#sink.events.length = 0;
		return this.read();
	}

	async read() {
		const rows = await this.#sink.snapshot((url) => this.#studio.luau(`${asLuau("ARGS", { url })}${file("snapshot.luau")}`, { timeoutSeconds: LUAU_SECONDS }));
		return new Map(rows.map((row) => [row.path, row]));
	}

	/** Ends a playtest an agent left running. */
	async endTests() {
		const left = (await this.#studio.links()) > 0;
		if (!left) return { left, clean: true };
		const { clean, detail } = await this.#studio.cleanUp();
		return { left, clean, detail };
	}
}

const close = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 0.002 : a === b);
const same = (a, b) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((value, index) => close(value, b[index])) : close(a, b));

/** What differs between two snapshots: "path.Property" for a change, "path" for what came or went. */
export function difference(before, after) {
	const changed = [];
	for (const [path, row] of before) {
		const now = after.get(path);
		if (!now || now.className !== row.className) {
			changed.push(path);
			continue;
		}
		if (now.attributes !== row.attributes && !sameJson(now.attributes, row.attributes)) changed.push(`${path}.attributes`);
		for (const [name, value] of Object.entries(row.properties)) if (!same(value, now.properties[name])) changed.push(`${path}.${name}`);
	}
	return { changed, added: [...after.keys()].filter((path) => !before.has(path)) };
}

function sameJson(a, b) {
	const sorted = (text) => JSON.stringify(Object.entries(JSON.parse(text)).sort());
	return sorted(a) === sorted(b);
}
