// What a click on the server's Update button does to the checkout, tried on a throwaway clone of a throwaway remote.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { wait } from "./harness.mjs";

const built = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const PARTS = ["config.js", "server-update.js"];

// The stand-in for a real build: it fails, or waits for a file, when the version it builds says so.
const BUILD = `
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const version = readFileSync("version.txt", "utf8");
appendFileSync(process.env.BUILDS, version + "\\n");
for (const folder of ["node_modules", "server/dist"]) mkdirSync(folder, { recursive: true });
writeFileSync("node_modules/version.txt", version);
if (version === "broken") process.exit(1);
// It outlives the server that is killed on it, so it gives up by itself if the test never lets it go.
for (const end = Date.now() + 60_000; version === "slow" && !existsSync(process.env.GO) && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 50));
for (const part of ${JSON.stringify(PARTS)}) copyFileSync(process.env.PARTS + "/" + part, "server/dist/" + part);
writeFileSync("server/dist/index.js", version);
writeFileSync("Tart.rbxmx", version);
`;

function checkout(t) {
	const root = mkdtempSync(join(tmpdir(), "tart-update-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
	const [remote, author, clone] = ["remote.git", "author", "clone"].map((name) => join(root, name));
	const env = { ...process.env, BUILDS: join(root, "builds.log"), GO: join(root, "go"), PARTS: built, TART_HOME: join(root, "home") };
	const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

	git(root, "init", "--quiet", "--bare", "-b", "main", remote);
	git(root, "clone", "--quiet", remote, author);
	const publish = (version) => {
		writeFileSync(join(author, "version.txt"), version);
		git(author, "add", "-A");
		git(author, "commit", "--quiet", "-m", version);
		git(author, "push", "--quiet", "origin", "HEAD:main");
		return git(author, "rev-parse", "HEAD");
	};
	const manifest = { name: "t", version: "1.0.0", type: "module", scripts: { prepare: "node build.mjs" } };
	writeFileSync(join(author, "package.json"), JSON.stringify(manifest));
	writeFileSync(join(author, "package-lock.json"), JSON.stringify({ name: "t", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "t", version: "1.0.0" } } }));
	writeFileSync(join(author, "build.mjs"), BUILD);
	writeFileSync(join(author, ".gitignore"), "node_modules/\nserver/dist/\n/Tart.rbxmx\n");
	publish("old");
	git(root, "clone", "--quiet", remote, clone);
	execFileSync(process.execPath, ["build.mjs"], { cwd: clone, env });

	/** Runs code beside the clone's own server, as `update`, and gives what it returns. */
	const start = (code) => {
		const url = JSON.stringify(pathToFileURL(join(clone, "server", "dist", "server-update.js")).href);
		const source = `const update = await import(${url}); const said = (one) => one.then((text) => text, (err) => "failed: " + err.message);
			console.log(JSON.stringify((await (async () => { ${code} })()) ?? null));`;
		return spawn(process.execPath, ["--input-type=module", "-e", source], { env, stdio: ["ignore", "pipe", "inherit"] });
	};
	const run = async (code) => {
		const child = start(code);
		let printed = "";
		child.stdout.on("data", (chunk) => (printed += chunk));
		await once(child, "close");
		return JSON.parse(printed);
	};
	const read = (path) => readFileSync(join(clone, path), "utf8");
	return {
		root, clone, author, env, publish, start, run, read, git,
		head: () => git(clone, "rev-parse", "HEAD"),
		installed: () => ["version.txt", "server/dist/index.js", "node_modules/version.txt", "Tart.rbxmx"].map(read),
		builds: () => readFileSync(env.BUILDS, "utf8").trim().split("\n").slice(1),
		apply: (commit) => run(`return said(update.applyServerUpdate("${commit}"))`),
		offered: async () => (await run("return update.pendingServerUpdate()"))?.to,
		leftovers: () => git(clone, "worktree", "list").split("\n").length - 1 + Number(git(clone, "status", "--porcelain") !== ""),
	};
}
const all = (version) => [version, version, version, version];

test("two clicks at once run one update, which replaces everything the build makes", async (t) => {
	const it = checkout(t);
	const commit = it.publish("new");
	const answers = await it.run(`const click = () => said(update.applyServerUpdate("${commit}")); return Promise.all([click(), click()])`);
	assert.match(answers[0], /^now at/);
	assert.equal(answers[1], answers[0]);
	assert.deepEqual(it.builds(), ["new"]);
	assert.deepEqual(it.installed(), all("new"));
	assert.equal(it.head(), commit);
	assert.equal(await it.offered(), undefined);
	assert.equal(it.leftovers(), 0);
});

test("a build that fails leaves the working version, and the update still on offer", async (t) => {
	const it = checkout(t);
	const before = it.head();
	const commit = it.publish("broken");
	assert.match(await it.apply(commit), /^failed: .*nothing changed/);
	assert.deepEqual(it.installed(), all("old"));
	assert.equal(it.head(), before);
	assert.equal(await it.offered(), commit);
	assert.equal(it.leftovers(), 0);
});

test("a server killed while it builds leaves the working version, and the next click finishes", async (t) => {
	const it = checkout(t);
	const commit = it.publish("slow");
	const killed = it.start(`await update.applyServerUpdate("${commit}")`);
	for (const deadline = Date.now() + 60_000; it.builds().length === 0 && Date.now() < deadline; ) await wait(50);
	killed.kill("SIGKILL");
	await once(killed, "close");
	assert.deepEqual(it.installed(), all("old"));
	assert.equal(await it.offered(), commit);
	writeFileSync(it.env.GO, "");
	assert.match(await it.apply(commit), /^now at/);
	assert.deepEqual(it.installed(), all("slow"));
});

test("only the commit that was offered is applied, and never over somebody's own work", async (t) => {
	const it = checkout(t);
	const before = it.head();
	const first = it.publish("new");
	const second = it.publish("newer");
	assert.match(await it.apply(first), /^failed: upstream moved/);

	appendFileSync(join(it.clone, "build.mjs"), "// mine\n");
	assert.match(await it.apply(second), /^failed: .*build\.mjs/);
	it.git(it.clone, "commit", "--quiet", "-am", "mine");
	const mine = it.head();
	assert.match(await it.apply(second), /^failed: .*commits of its own/);
	assert.equal(it.head(), mine);
	it.git(it.clone, "reset", "--quiet", "--hard", before);

	// Git only finds this one when the new files go in, which is after the build was swapped.
	writeFileSync(join(it.author, "notes.txt"), "theirs");
	const third = it.publish("newest");
	writeFileSync(join(it.clone, "notes.txt"), "mine");
	assert.match(await it.apply(third), /^failed: [^]*notes\.txt/);
	assert.deepEqual([...it.installed(), it.read("notes.txt"), it.head()], [...all("old"), "mine", before]);
});
