// Whether a pull request's description carries the benchmarks that .github/pull_request_template.md asks for.
//
//   node server/scripts/check-pr.mjs EVENT_JSON CHANGED_FILES

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SPEED_HEADER = "| median milliseconds | before | after | change |";
const SPEED_ROW = /^\| (?:direct|proxy|cold start): [^|]+\| *[\d.]+ *\| *[\d.]+ *\|/gm;
const AGENTS_SEE = /^(server\/src\/|server\/plugin-tools\.json$|src\/plugin\/|\.claude\/skills\/|AGENTS\.md$)/;
const isTest = (file) => file.endsWith(".test.ts");

export function missing(body, files) {
	const text = (body ?? "").replaceAll("\r\n", "\n").replace(/<!--.*?-->/gs, "");
	const problems = [];
	if (!text.includes(SPEED_HEADER) || !text.match(SPEED_ROW)) {
		problems.push("Speed: paste the table that `mise run bench-pr` prints.");
	}
	const seen = files.filter((file) => AGENTS_SEE.test(file) && !isTest(file));
	const reports = text.match(/^right answers +\d+ of \d+/gm)?.length ?? 0;
	if (seen.length > 0 && reports < 2 && !/^Not needed: *\S.{9,}/m.test(text)) {
		problems.push(`Real agents: this changes what agents may see (${seen.slice(0, 3).join(", ")}${seen.length > 3 ? ` and ${seen.length - 3} more` : ""}). Paste the agent-bench reports from before and after, or a line "Not needed: " with the reason.`);
	}
	return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [event, changed] = process.argv.slice(2).map((path) => readFileSync(path, "utf8"));
	const problems = missing(JSON.parse(event).pull_request.body, changed.split("\n").filter(Boolean));
	for (const problem of problems) console.log(`::error title=Benchmarks missing::${problem}`);
	if (problems.length > 0) {
		console.log("Edit the description and this check runs again. How: docs/development.md, under Pull requests.");
		process.exitCode = 1;
	}
}
