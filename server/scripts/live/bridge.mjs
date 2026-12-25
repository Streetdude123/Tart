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
		// Its tool list doesn't wait for the port, and the agent's own server must not get there first.
		await bridge.#process.execute({ code: "return tart.status();" });
		return bridge;
	}

	async close() {
		await this.#process.stop();
		this.tap.close();
	}
}
