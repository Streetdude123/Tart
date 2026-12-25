// Which lines of a few server files ran in the test processes this is preloaded into. Node's own coverage does it for every file, and takes a second.
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector";
import { SourceMap } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WATCHED = "TART_TEST_WATCHED";
export const PRELOAD = import.meta.url;

export class Ran {
	#folder = mkdtempSync(join(tmpdir(), "tart-ran-"));
	#urls;

	/** Watches these built files. */
	constructor(urls) {
		this.#urls = urls;
	}

	get env() {
		return { ...process.env, [WATCHED]: JSON.stringify({ folder: this.#folder, urls: this.#urls }) };
	}

	/** Whether each line of the source ran, of those that something was built from. Call it once, when the tests are over. */
	linesOf(url) {
		const code = readFileSync(fileURLToPath(url), "utf8");
		const map = new SourceMap(JSON.parse(readFileSync(`${fileURLToPath(url)}.map`, "utf8")));
		const seen = readdirSync(this.#folder).flatMap((name) => JSON.parse(readFileSync(join(this.#folder, name), "utf8"))).filter((script) => script.url === url);
		const lines = new Map();
		let start = 0;
		for (const [index, text] of code.split("\n").entries()) {
			const column = text.search(/\S/);
			const { originalLine } = column < 0 ? {} : map.findEntry(index, column);
			if (originalLine !== undefined) {
				const ran = seen.some(({ functions }) => countAt(functions, start + column) > 0);
				lines.set(originalLine + 1, ran || lines.get(originalLine + 1) === true);
			}
			start += text.length + 1;
		}
		return lines;
	}

	remove() {
		rmSync(this.#folder, { recursive: true, force: true });
	}
}

/** The smallest range around a place has its count. */
function countAt(functions, offset) {
	let [count, length] = [0, Infinity];
	for (const { ranges } of functions) {
		for (const range of ranges) {
			if (range.startOffset > offset || range.endOffset <= offset || range.endOffset - range.startOffset > length) continue;
			[count, length] = [range.count, range.endOffset - range.startOffset];
		}
	}
	return count;
}

if (process.env[WATCHED]) {
	const { folder, urls } = JSON.parse(process.env[WATCHED]);
	const session = new Session();
	session.connect();
	session.post("Profiler.enable");
	session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
	process.on("exit", () => {
		session.post("Profiler.takePreciseCoverage", (err, answer) => {
			const scripts = err ? [] : answer.result.filter(({ url }) => urls.includes(url.split("?")[0])).map((script) => ({ ...script, url: script.url.split("?")[0] }));
			if (scripts.length > 0) writeFileSync(join(folder, randomUUID()), JSON.stringify(scripts));
		});
	});
}
