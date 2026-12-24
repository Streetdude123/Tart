// Whether a one-call playtest says what the game threw, and says nothing of a game that threw nothing.

import { median, ms } from "./studio.mjs";

const NAME = "TartLiveThrows";
const LABEL = "game errors: ";
const CLEAN_RUNS = 2;

/** Puts scripts that throw into the edit place for as long as `job` takes. */
async function withThrowers(studio, job) {
	const make = (className, parent, source) =>
		`local s = Instance.new("${className}") s.Name = "${NAME}" s.Source = ${JSON.stringify(source)} s.Parent = ${parent}`;
	await studio.luau(`do ${make("Script", 'game:GetService("ServerScriptService")', "error('live startup')")} end
do ${make("LocalScript", 'game:GetService("StarterPlayer").StarterPlayerScripts', "error('live client', 0)")} end
warn("edit noise") task.spawn(error, "live edit error")`);
	try {
		return await job();
	} finally {
		await studio.luau(`for _, s in game:QueryDescendants("#${NAME}") do s:Destroy() end`);
	}
}

/** The fixture has a script that always throws. It sleeps for as long as `job` takes. */
async function withoutNoisy(studio, job) {
	const enable = (on) => studio.luau(`game:GetService("ServerScriptService").Fixture.Noisy.Enabled = ${on}`);
	await enable(false);
	try {
		return await job();
	} finally {
		await enable(true);
	}
}

const run = async (studio, args) => {
	const startedAt = performance.now();
	const { text } = await studio.tool("playtest", { action: "run", format: "text", ...args });
	return { text, took: performance.now() - startedAt };
};

export const runErrors = [
	{
		name: "clean-run",
		seconds: 12,
		proves: "a run of a game that throws nothing has no line on errors, other plugins' and Studio's own included",
		async run({ studio }) {
			const runs = [];
			await withoutNoisy(studio, async () => {
				for (let round = 0; round < CLEAN_RUNS; round += 1) runs.push(await run(studio, { server: "task.wait(1) return 1" }));
			});
			const wrong = runs.find(({ text }) => text !== "server:\nreturned: 1");
			return { ok: !wrong, value: `${wrong ? `said ${JSON.stringify(wrong.text)}` : "nothing extra"}, ${ms(median(runs.map(({ took }) => took)))} a run` };
		},
	},
	{
		name: "run-says-errors",
		seconds: 12,
		proves: "errors from startup reach the reply once each, from server and client, with where they came from, and none from the edit window; one thrown as the test ends isn't promised",
		run: ({ studio }) =>
			withThrowers(studio, async () => {
				const { text } = await withoutNoisy(studio, () => run(studio, { client: "task.wait(1) return 1" }));
				const line = text.split("\n").find((each) => each.startsWith(LABEL)) ?? "";
				const ok = /^game errors: 1 on the server, 1 on client 1; first: /.test(line) || /^game errors: 1 on client 1, 1 on the server; first: /.test(line);
				return { ok: ok && line.includes(NAME) && !line.includes("live edit error"), value: line || `no line in ${JSON.stringify(text)}` };
			}),
	},
	{
		name: "file-names",
		seconds: 2,
		proves: "code marked as read from a file fails with that file's name and its own line, in both ways it can fail",
		async run({ studio }) {
			const mark = "--[[@src/my dir/Kit.luau]]";
			const said = [];
			for (const code of ["local a = 1\nerror('here')", "local a = 1\nlocal = 2"]) {
				said.push(await studio.run("return await studio.run_luau({ code: luau, format: 'text' }).then((reply) => reply.text, (err) => err.message);", mark + code));
			}
			return { ok: said.every((text) => text.includes("src/my dir/Kit.luau:2:")), value: said.map((text) => text.slice(0, 200)).join(" / ") };
		},
	},
];
