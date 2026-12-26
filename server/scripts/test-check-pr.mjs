import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { missing, SPEED_HEADER } from "./check-pr.mjs";
import { REPO } from "./uses.mjs";

const TEMPLATE = readFileSync(join(REPO, ".github/pull_request_template.md"), "utf8");
const SPEED = `${SPEED_HEADER}\r\n|---|---:|---:|---:|\r\n| direct: 1 call | 1.91 | 1.80 | -6% |\r\n`;
const REPORT = "right answers                 20 of 20\n";
const DOCS = ["README.md", "server/src/bridge-link.test.ts"];
const SEEN = ["server/src/query.ts"];
const kinds = (body, files) => missing(body, files).map((problem) => problem.split(":")[0]);

test("a pull request needs its benchmarks", () => {
	assert.deepEqual(kinds(null, DOCS), ["Speed"]);
	assert.deepEqual(kinds(TEMPLATE, SEEN), ["Speed", "Real agents"]);
	assert.deepEqual(kinds(SPEED_HEADER, DOCS), ["Speed"]);
	assert.deepEqual(kinds(`<!-- ${SPEED} -->`, DOCS), ["Speed"]);
	assert.deepEqual(kinds(SPEED, DOCS), []);
	assert.deepEqual(kinds(SPEED + REPORT, SEEN), ["Real agents"]);
	assert.deepEqual(kinds(SPEED + REPORT + REPORT, SEEN), []);
	assert.deepEqual(kinds(`${SPEED}Not needed: `, SEEN), ["Real agents"]);
	assert.deepEqual(kinds(`${SPEED}Not needed: only renames a private variable`, SEEN), []);
});
