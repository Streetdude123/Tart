// node publish.mjs FROM TO [NAME...]: copies a run's records without what is only about the computer and the account they were made on.
// Give it the Roblox name of whoever was signed in to Studio: nothing in a record says which name that is.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

const [from, to, ...names] = process.argv.slice(2);
if (!to) throw new Error("node publish.mjs FROM TO [NAME...]");

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const users = escaped(basename(dirname(homedir())));
// Claude Code writes a path as one name too, with dashes.
const HOME = new RegExp(`(${users}(?:\\\\+|/+|-))${escaped(userInfo().username)}\\b`, "gi");
const TOKEN = /\b[0-9a-f]{64}\b/g;
const text = (value) => names.reduce((told, name) => told.replaceAll(name, "SomePlayer"), value.replace(HOME, "$1you").replace(TOKEN, "<token>"));
const deep = (value) => {
	if (typeof value === "string") return text(value);
	if (Array.isArray(value)) return value.map(deep);
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, deep(inner)]));
	return value;
};

const KEPT = {
	text: ({ type, text }) => ({ type, text }),
	tool_use: ({ type, id, name, input }) => ({ type, id, name, input }),
	tool_result: ({ type, tool_use_id, is_error, content }) => ({ type, tool_use_id, is_error, content: Array.isArray(content) ? content.map(block) : content }),
	image: () => ({ type: "text", text: "[a picture, left out of this copy]" }),
};
function block(given) {
	return KEPT[given.type]?.(given);
}

function row(given) {
	const { at, type, subtype } = given;
	if (type === "system" && subtype === "init") return { at, type, subtype, model: given.model, claude_code_version: given.claude_code_version, tools: given.tools };
	if (type === "result") {
		const { is_error, duration_ms, duration_api_ms, num_turns, total_cost_usd, usage, result } = given;
		return { at, type, subtype, is_error, duration_ms, duration_api_ms, num_turns, total_cost_usd, usage, result };
	}
	if (type !== "assistant" && type !== "user") return undefined;
	const { id, role, model, content, usage } = given.message;
	const blocks = Array.isArray(content) ? content.map(block).filter(Boolean) : content;
	return blocks.length === 0 ? undefined : { at, type, message: { id, role, model, content: blocks, usage } };
}

for (const name of readdirSync(from, { recursive: true }).map(String)) {
	const path = join(from, name);
	if (!name.endsWith(".jsonl") || !statSync(path).isFile()) continue;
	const isSummary = basename(name) === "results.jsonl";
	const rows = readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	const kept = rows.map((given) => (isSummary ? given : row(given))).filter(Boolean).map(deep);
	mkdirSync(dirname(join(to, name)), { recursive: true });
	writeFileSync(join(to, name), `${kept.map((one) => JSON.stringify(one)).join("\n")}\n`);
}
