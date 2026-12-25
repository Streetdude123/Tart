// Whether a test runs with the lag and on the device it asked for, and leaves the person's own as they were.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IN_PLUGIN_VM, client, sleep } from "./studio.mjs";

const NAME = "TartLiveConditions";
const REMOTE = "TartLiveEcho";
const LAG = 200;
// Studio saves its settings a second after a change.
const SAVED_WITHIN_MS = 5_000;

const SETTINGS = `local n = settings():GetService("NetworkSettings") local d = game:GetService("StudioDeviceSimulatorService")
return { lag = n.InboundNetworkMinDelayMs + n.OutboundNetworkMinDelayMs, device = d:GetDeviceAsync(), turned = d:GetOrientationAsync().Name }`;
const ownSettings = (studio) => studio.luau(SETTINGS, IN_PLUGIN_VM);

/** What a Studio that opens now would start with, both ways added. */
export function savedLag() {
	const xml = readFileSync(join(process.env.LOCALAPPDATA, "Roblox", "GlobalSettings_13.xml"), "utf8");
	return ["Inbound", "Outbound"].reduce((sum, way) => sum + Number(new RegExp(`"${way}NetworkMinDelayMs">([^<]*)`).exec(xml)?.[1] ?? 0), 0);
}

async function untilSaved(lag) {
	for (const deadline = Date.now() + SAVED_WITHIN_MS; savedLag() !== lag && Date.now() < deadline; ) await sleep(50);
	return savedLag();
}

const EDIT = `local s = Instance.new("LocalScript") s.Name = "${NAME}" s.Source = 'script.Parent:SetAttribute("Touch", game:GetService("UserInputService").TouchEnabled)' s.Parent = game:GetService("StarterPlayer").StarterPlayerScripts
local e = Instance.new("Script") e.Name = "${NAME}" e.Source = 'local r = Instance.new("RemoteFunction") r.Name = "${REMOTE}" r.OnServerInvoke = function() return true end r.Parent = game:GetService("ReplicatedStorage")' e.Parent = game:GetService("ServerScriptService")`;
const PLAYED = `local r = game:GetService("ReplicatedStorage"):WaitForChild("${REMOTE}") r:InvokeServer() local fastest = math.huge
for _ = 1, 5 do local t = os.clock() r:InvokeServer() fastest = math.min(fastest, os.clock() - t) end
local view = workspace.CurrentCamera.ViewportSize
return { trip = math.round(fastest * 1000), first = game:GetService("Players").LocalPlayer.PlayerScripts:GetAttribute("Touch"), touch = game:GetService("UserInputService").TouchEnabled, isUpright = view.Y > view.X, view = math.round(view.X) .. "x" .. math.round(view.Y) }`;

async function played(studio, options, players) {
	if (studio.mayBeRunning) await studio.stop();
	const before = await ownSettings(studio);
	await studio.luau(EDIT);
	try {
		await studio.start({ ...options, ...(players > 1 ? { players } : {}) });
		const seen = await Promise.all(Array.from({ length: players }, (_, i) => studio.luau(PLAYED, client(i + 1))));
		await studio.stop();
		const after = await ownSettings(studio);
		const saved = await untilSaved(before.lag);
		const isBack = JSON.stringify(after) === JSON.stringify(before) && saved === before.lag;
		return { seen, isBack, told: `${isBack ? "all as it was" : `was ${JSON.stringify(before)}, is ${JSON.stringify(after)}, saved lag ${saved}`}` };
	} finally {
		if (studio.mayBeRunning) await studio.stop();
		await studio.luau(`for _, s in game:QueryDescendants("#${NAME}") do s:Destroy() end`);
	}
}

const isLagged = ({ trip }) => trip >= LAG && trip < LAG * 1.75;
const describe = ({ trip, view, touch }) => `${trip} ms, ${view}${touch ? " with touch" : ""}`;

/** For checks.mjs. */
export const conditionChecks = [
	{
		name: "lag-and-phone",
		seconds: 9,
		proves: "a test with lag and on a phone has both, touch from the game's first line on, and what the person had comes back and is what's saved",
		async run({ studio }) {
			const { seen: [one], isBack, told } = await played(studio, { lag: LAG, device: "phone portrait" }, 1);
			return { ok: isLagged(one) && one.first === true && one.touch && one.isUpright && isBack, value: `${describe(one)}, ${one.first ? "" : "NOT "}from the first line; ${told}` };
		},
	},
];

/** By itself, as it opens three windows. */
export const conditionsTwo = {
	name: "lag-and-tablet-two",
	seconds: 25,
	proves: "in a multiplayer test every client has the lag and the device, added once, and what the person had comes back",
	async run({ studio }) {
		const { seen, isBack, told } = await played(studio, { lag: LAG, device: "tablet" }, 2);
		return { ok: seen.every((one) => isLagged(one) && one.touch && !one.isUpright) && isBack, value: `${seen.map(describe).join("; ")}; ${told}` };
	},
};
