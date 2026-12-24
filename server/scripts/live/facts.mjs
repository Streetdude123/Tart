// What Studio answered to probes/facts.luau, and what it answered before. tests/ holds the stand-ins to the same file.

import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { REPO } from "./build.mjs";

export const FACTS_FILE = join(REPO, "tests", "studio-facts.json");
export const NOT_RECORDED = "not recorded";
const COULD_NOT_ASK = "couldn't ask";

export const readFacts = (path = FACTS_FILE) => JSON.parse(readFileSync(path, "utf8"));

export class Facts {
	#recorded = readFacts();
	#answers = {};

	/** Takes in the answers to `names` and says how they compare with the recorded ones. */
	compare(answers, names) {
		Object.assign(this.#answers, answers);
		const changed = [];
		const counts = { same: 0, fresh: 0 };
		for (const name of new Set([...names, ...Object.keys(answers)])) {
			const answer = answers[name] ?? `${COULD_NOT_ASK}: no answer`;
			const before = this.#recorded[name];
			if (answer.startsWith(COULD_NOT_ASK)) changed.push(`${name}: ${answer}`);
			else if (before === undefined || before === NOT_RECORDED) counts.fresh += 1;
			else if (before.answer === answer) counts.same += 1;
			else changed.push(`${name} was "${before.answer}" on ${before.studio}, now "${answer}"`);
		}
		const summary = `${counts.same} as recorded, ${counts.fresh} not recorded before, ${changed.length} different`;
		const value = [summary, ...changed].join("; ");
		// What nobody recorded has nothing to be judged by.
		return changed.length === 0 && counts.fresh > 0 ? { skip: `${value}: --record them, and compare them with the offline stand-ins` } : { ok: changed.length === 0, value };
	}

	/** Writes what Studio answered over what was recorded; facts it wasn't asked stay as they were. */
	save(path, studio) {
		const kept = { ...this.#recorded };
		const answered = Object.entries(this.#answers).filter(([, answer]) => !answer.startsWith(COULD_NOT_ASK));
		for (const [name, answer] of answered) kept[name] = { answer, studio };
		const lines = Object.keys(kept).sort().map((name) => {
			const fact = kept[name];
			const value = fact === NOT_RECORDED ? JSON.stringify(fact) : `{ "answer": ${JSON.stringify(fact.answer)}, "studio": ${JSON.stringify(fact.studio)} }`;
			return `\t${JSON.stringify(name)}: ${value}`;
		});
		writeFileSync(path, `{\n${lines.join(",\n")}\n}\n`);
		return answered.length;
	}
}

/** Runs `job` with an address that takes any POST whole and any WebSocket, and never answers a GET, so only Studio's own limit can refuse one. */
export async function withSink(job) {
	const servers = [];
	const listen = (host, port) => {
		const server = createServer((request, response) => request.resume().once("end", () => request.method === "GET" || response.end("ok")));
		servers.push({ server, sockets: new WebSocketServer({ server }).on("error", () => {}) });
		return new Promise((resolve) => server.once("error", resolve).listen(port, host, resolve)).then(() => server.address()?.port);
	};
	try {
		const port = await listen("127.0.0.1", 0);
		// Windows tries localhost at ::1 first and takes 2 s to hear that nobody is there.
		await listen("::1", port);
		return await job(`http://localhost:${port}/`);
	} finally {
		for (const { server, sockets } of servers) {
			for (const socket of sockets.clients) socket.terminate();
			server.close();
			server.closeAllConnections();
		}
	}
}

export const httpAlive = (studio) => withSink((url) => studio.probe("http_alive", { args: { url }, timeoutSeconds: 40 }));
