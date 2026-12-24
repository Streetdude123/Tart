// The person's own Tart runs in the fixture's window too, beside the test plugin. build.mjs keeps their names apart; this finds what they still share.

import { withSink } from "./facts.mjs";
import { sleep } from "./studio.mjs";

export const STREAMS = 4;
const LOOKS = 6;

export const otherTart = {
	name: "other-plugins",
	seconds: 4,
	proves: "plugins beside this one, such as the person's own Tart, leave it the stream clients it needs",
	async run({ studio }) {
		let got = 0;
		// One that finds no server takes a stream for a moment at every try, which isn't a stream it holds.
		for (let look = 0; look < LOOKS && got < STREAMS; look += 1) {
			if (look) await sleep(500);
			const { streamClients } = await withSink((url) => studio.probe("facts", { args: { only: ["streamClients"], url }, timeoutSeconds: 30 }));
			const now = Number(streamClients.match(/^\d+/)?.[0]);
			if (!now) return { ok: false, value: streamClients };
			got = Math.max(got, now);
		}
		const others = STREAMS - got;
		return {
			ok: others < STREAMS - 1,
			value: others > 0
				? `other plugins hold ${others} of this window's ${STREAMS} streams. If one is a Tart, its agents see these playtests as their own: leave them idle, since a stop from one ends this run's test`
				: `no other plugin holds a stream here, so a Tart of the person's is absent or not connected`,
		};
	},
};
