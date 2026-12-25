import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { Build } from "./build-stamp.js";

it("an identical rebuild is the same build, and a real change is a new one once it settles", () => {
	const dist = mkdtempSync(join(tmpdir(), "tart-build-"));
	let builds = 0;
	const write = (name: string, source: string) => {
		const path = join(dist, name);
		writeFileSync(path, source);
		builds += 1;
		utimesSync(path, builds, builds);
	};
	try {
		write("index.js", "run(1);");
		write("mcp.js", "serve();");
		const build = new Build(dist);

		write("index.js", "run(1);");
		write("mcp.js", "serve();");
		write("index.test.js", "a new test file");
		write("stand-ins.testing.js", "what tests share");
		assert.equal(build.isReplaced(), false);
		assert.equal(build.isReplaced(), false);
		assert.equal(new Build(dist).runningStamp, build.runningStamp);

		write("index.js", "run(2);");
		assert.equal(build.isReplaced(), false, "still being written");
		assert.equal(build.isReplaced(), true);
	} finally {
		rmSync(dist, { recursive: true, force: true });
	}
});
