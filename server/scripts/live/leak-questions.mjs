// Whether a script that leaks is the first one named.

import { withScripts } from "./studio.mjs";

const NAME = "TartLiveLeaky";
const SECONDS = 2;
const LEAKS = `local held = {}
game:GetService("RunService").Heartbeat:Connect(function()
	local part = Instance.new("Part")
	part.Parent = workspace
	part.Parent = nil
	table.insert(held, part)
end)`;

/** For checks.mjs. */
export const leakChecks = [
	{
		name: "leaking-script",
		seconds: 12,
		proves: "a script that keeps parts it took out of the game comes first by growth, as a steady leak with their number, and one reading counts them too",
		async run({ studio }) {
			if (studio.mayBeRunning) await studio.stop();
			return withScripts(studio, NAME, { server: LEAKS }, async () => {
				studio.mayBeRunning = true;
				const { text } = await studio.tool("profile_scripts", { memory: SECONDS });
				const [, first = text] = text.split("\n");
				const [, held, more] = /holds (\d+) removed Part \(\+(\d+)\)/.exec(first) ?? [];
				const isNamed = first.startsWith(`  ServerScriptService.${NAME}: `) && first.endsWith("; steady");
				const { text: now } = await studio.tool("profile_scripts", { memory: 0 });
				const later = Number(new RegExp(`${NAME}: .*holds (\\d+) removed Part`).exec(now)?.[1] ?? 0);
				return { ok: isNamed && Number(more) >= SECONDS * 10 && later >= Number(held), value: `${first.trim()}; then ${later} held` };
			});
		},
	},
];
