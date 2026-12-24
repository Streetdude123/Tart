// Where the place itself reports: what it holds, and what the running game did. No product sits between, so neither can flatter itself.

import { createServer } from "node:http";

const WAIT_MS = 30_000;

export class Sink {
	#servers = [];
	#waiting = [];
	events = [];

	static async open() {
		const sink = new Sink();
		const take = (request, response) => {
			const chunks = [];
			request.on("data", (chunk) => chunks.push(chunk));
			request.on("end", () => {
				response.end("ok");
				try {
					sink.#take(JSON.parse(Buffer.concat(chunks).toString()));
				} catch {} // An agent may send anything here.
			});
		};
		const port = await sink.#listen(take, "127.0.0.1", 0);
		// Whoever tries localhost's other address first would wait two seconds, and a game that ends by then never reports.
		await sink.#listen(take, "::1", port).catch(() => {});
		sink.url = `http://localhost:${port}/`;
		return sink;
	}

	#listen(take, host, port) {
		const server = createServer(take);
		return new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(port, host, () => {
				this.#servers.push(server);
				resolve(server.address().port);
			});
		});
	}

	#take(message) {
		if (message.event === "snapshot") this.#waiting.shift()?.(message.fields.rows);
		else this.events.push(message);
	}

	/** The next snapshot, which `send` has the place post. */
	async snapshot(send) {
		let timer;
		const rows = new Promise((resolve, reject) => {
			this.#waiting.push(resolve);
			timer = setTimeout(() => reject(new Error("the place never posted its snapshot; is HttpEnabled on?")), WAIT_MS);
		});
		rows.catch(() => {});
		try {
			await send(this.url);
			return await rows;
		} finally {
			clearTimeout(timer);
		}
	}

	close() {
		for (const server of this.#servers) {
			server.close();
			server.closeAllConnections();
		}
	}
}
