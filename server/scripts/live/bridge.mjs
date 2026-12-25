// What a real setup has between an agent and Studio: a bridge in a process of its own. Behind a Wiretap, so both can be made to fail.

import { startClient } from "../harness.mjs";
import { serverEnv } from "./studio.mjs";
import { Wiretap } from "./wiretap.mjs";

export class Bridge {
	#process;

	static async open({ home, port, dist }, trace) {
		const bridge = new Bridge();
		bridge.tap = await Wiretap.open(port, trace);
		bridge.port = bridge.tap.serverPort;
		bridge.#process = startClient({ env: serverEnv({ home, port: bridge.port }) }, { dist });
		await bridge.#process.initialize();
		// It listens once it has answered this, so the agent's own server finds it.
		await bridge.#process.request("tools/list");
		return bridge;
	}

	/** The agent's server has to start the next one itself. */
	kill() {
		return this.#process.stop();
	}

	async close() {
		await this.#process.stop();
		this.tap.close();
	}
}
