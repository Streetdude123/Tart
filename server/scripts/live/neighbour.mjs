// The person's own Gizmo runs in the fixture's window too, beside the test plugin. build.mjs keeps their names apart; this finds what they still share.

import { withSink } from "./facts.mjs";

const STREAMS = 4;

export const otherGizmo = {
	name: "other-plugins",
	seconds: 1,
	proves: "plugins beside this one, such as the person's own Gizmo, leave it the stream clients it needs",
	async run({ studio, facts }) {
		const { streamClients } = await withSink((url) => studio.probe("facts", { args: { only: ["streamClients"], url }, timeoutSeconds: 30 }));
		const got = Number(streamClients.match(/^\d+/)?.[0]);
		if (!got) return { ok: false, value: streamClients };
		const others = STREAMS - got;
		facts.neighbour = others > 0;
		return {
			ok: others < STREAMS - 1,
			value: others > 0
				? `other plugins hold ${others} of this window's ${STREAMS} streams. If one is a Gizmo, its agents see these playtests as their own: leave them idle, since a stop from one ends this run's test`
				: `no other plugin holds a stream here, so a Gizmo of the person's is absent or not connected`,
		};
	},
};
