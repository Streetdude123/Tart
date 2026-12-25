// Loaded into the server that runs behind a Wiretap, which it would take for the process of every Studio. Shows it Windows' connections as if nothing stood between.

import child from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

const { LIVE_TAPPED: tapped } = process.env;
const { execFile } = child;
const run = promisify(execFile);

/** Adds a line for each of the wiretap's connections to the server, with the process that has the connection it passes on. */
function withoutTap(listed) {
	const { port, serverPort, connections } = JSON.parse(readFileSync(tapped, "utf8"));
	const lines = connections.flatMap(([studio, ours]) => {
		const [, id] = new RegExp(`127\\.0\\.0\\.1:${studio}\\s+127\\.0\\.0\\.1:${port}\\s.*?(\\d+)\\s*$`, "m").exec(listed) ?? [];
		return id ? [`  TCP    127.0.0.1:${ours}    127.0.0.1:${serverPort}    TAPPED    ${id}`] : [];
	});
	return [listed, ...lines, ""].join("\n");
}

child.execFile = Object.assign((...given) => execFile(...given), {
	[promisify.custom]: async (file, ...given) => {
		const done = await run(file, ...given);
		return file === "netstat" ? { ...done, stdout: withoutTap(done.stdout) } : done;
	},
});
syncBuiltinESMExports();
