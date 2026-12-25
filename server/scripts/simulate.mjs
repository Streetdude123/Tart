// Simulated Studio windows, in Lune.
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
export const skip = spawnSync("lune", ["--version"]).status === 0 ? false : "lune isn't installed";

/** Starts windows that dial `port`, and gives what closes them. `onEvent` gets what they tell this driver. */
export function simulate(setup, onEvent = () => {}) {
	const studio = spawn("lune", ["run", "tests/sim/Studio", JSON.stringify({ root, ...setup })], { cwd: root });
	let errors = "";
	createInterface({ input: studio.stdout }).on("line", (line) => {
		try {
			onEvent(JSON.parse(line));
		} catch {
			errors += `${line}\n`;
		}
	});
	studio.stderr.on("data", (chunk) => (errors += chunk));
	return () => {
		studio.kill();
		if (errors) console.error(errors);
	};
}
