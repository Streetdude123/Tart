// Which functions ran, as V8 counts them, in this process and in every server that a run starts.
// Preloaded into a server it answers for its thread: a server is ended without a goodbye, so nothing can be asked of it later.

import { Session } from "node:inspector";
import { connect, createServer } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMainThread } from "node:worker_threads";

const PORT = "TART_LIVE_COVER";
const HERE = import.meta.url;

/** Counts from now on. `take` gives [url, [[start, end, count], ...]] of each file since the last `take`. */
class Counter {
	#session = new Session();

	constructor() {
		this.#session.connect();
		this.#session.post("Profiler.enable");
		this.#session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
	}

	take() {
		let taken = [];
		this.#session.post("Profiler.takePreciseCoverage", (err, answer) => {
			if (err) throw err;
			taken = answer.result
				.filter(({ url }) => url.startsWith("file:") && !url.includes("/node_modules/") && url !== HERE)
				.map(({ url, functions }) => [url, functions.map(({ ranges: [{ startOffset, endOffset, count }] }) => [startOffset, endOffset, count])]);
		});
		return taken;
	}

	stop() {
		this.#session.disconnect();
	}
}

export class Cover {
	#own = new Counter();
	#servers = new Set();
	/** Files of a server that ended before it could say what ran in them; `true` stands for all it could have. */
	#lost = [];
	/** What the servers' own threads were seen to load: they all load the same. */
	#threadFiles = new Set();
	#listener;
	#optionsBefore = process.env.NODE_OPTIONS;

	/** Every server started from now on, by this process or one below it, is covered from its first line. */
	static async open() {
		const cover = new Cover();
		cover.#listener = createServer((socket) => cover.#meet(socket)).unref();
		await new Promise((resolve, reject) => cover.#listener.once("error", reject).listen(0, "127.0.0.1", resolve));
		process.env[PORT] = String(cover.#listener.address().port);
		process.env.NODE_OPTIONS = `${cover.#optionsBefore ?? ""} --import ${pathToFileURL(fileURLToPath(HERE)).href}`.trim();
		return cover;
	}

	#meet(socket) {
		const server = { socket, files: undefined, isThread: false, waiting: [] };
		server.waiting.push(({ isThread }) => (server.isThread = isThread));
		this.#servers.add(server);
		let said = "";
		socket.setEncoding("utf8").on("data", (chunk) => {
			said += chunk;
			for (let end = said.indexOf("\n"); end >= 0; end = said.indexOf("\n")) {
				server.waiting.shift()?.(JSON.parse(said.slice(0, end)));
				said = said.slice(end + 1);
			}
		});
		socket.on("error", () => {}).on("close", () => {
			this.#servers.delete(server);
			const isKnownThread = server.isThread && this.#threadFiles.size > 0;
			this.#lost.push(...(server.files ?? (isKnownThread ? this.#threadFiles : [true])));
			for (const give of server.waiting) give([]);
		});
	}

	/** What ran since the last `take`: { counted: [[url, functions], ...], lost: [url or true, ...] }. */
	async take() {
		const own = this.#own.take();
		const theirs = await Promise.all([...this.#servers].map(async (server) => {
			const counted = await new Promise((resolve) => {
				server.waiting.push(resolve);
				server.socket.write("take\n");
			});
			server.files = [...new Set([...(server.files ?? []), ...counted.map(([url]) => url)])];
			if (server.isThread) for (const file of server.files) this.#threadFiles.add(file);
			return counted;
		}));
		return { counted: [...own, ...theirs.flat()], lost: this.#lost.splice(0) };
	}

	close() {
		this.#own.stop();
		this.#listener.close();
		for (const { socket } of this.#servers) socket.destroy();
		delete process.env[PORT];
		if (this.#optionsBefore === undefined) delete process.env.NODE_OPTIONS;
		else process.env.NODE_OPTIONS = this.#optionsBefore;
	}
}

if (process.env[PORT]) {
	const counter = new Counter();
	const socket = connect(Number(process.env[PORT]), "127.0.0.1").on("error", () => {}).unref();
	socket.write(`${JSON.stringify({ isThread: !isMainThread })}\n`);
	socket.on("data", (asked) => {
		for (const _ of asked.toString().matchAll(/take/g)) socket.write(`${JSON.stringify(counter.take())}\n`);
	});
}
