// What a real setup has between an agent and Studio: a bridge in a process of its own. Behind a Wiretap, so both can be made to fail.

import { join } from "node:path";
import { startClient, untilOwner } from "../harness.mjs";
import { serverEnv } from "./studio.mjs";
import { Wiretap } from "./wiretap.mjs";

export class Bridge {
	#process;

	static async open({ home, port, dist }, trace) {
		const bridge = new Bridge();
		const tapped = join(home, "tapped.json");
		const behind = { NODE_OPTIONS: `--import ${new URL("./behind-tap.mjs", import.meta.url).href}`, LIVE_TAPPED: tapped };
		bridge.tap = await Wiretap.open(port, trace, tapped);
		bridge.port = bridge.tap.serverPort;
		bridge.#process = startClient({ env: { ...serverEnv({ home, port: bridge.port }), ...behind } }, { dist });
		await untilOwner(bridge.#process);
		return bridge;
	}

	async close() {
		await this.#process.stop();
		this.tap.close();
	}
}
