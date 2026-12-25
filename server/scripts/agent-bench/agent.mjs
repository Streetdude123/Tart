// One headless Claude with one product and nothing else. Every line it prints is kept, stamped with when it came.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

export const MODEL = "claude-sonnet-5-6";
export const EFFORT = "medium";
export const MAX_TURNS = 30;
const MAX_MINUTES = 12;
// The same for all, so no name hints at anything.
const SERVER = "studio";
const PREFIX = `mcp__${SERVER}__`;
// Claude Code gives an agent the descriptions of most tools only when it looks for them, and it needs this one for that.
const SEARCH = "ToolSearch";
// Dollars per million tokens, to say what a run would have cost had nothing of its first request been cached by an earlier one.
const PRICE = { read: 0.1, write: 4 };

const FLAGS = [
	"--model", MODEL,
	"--effort", EFFORT,
	"--max-turns", String(MAX_TURNS),
	"--output-format", "stream-json", "--verbose",
	"--strict-mcp-config",
	"--tools", SEARCH,
	"--allowedTools", `mcp__${SERVER}`,
	"--permission-mode", "dontAsk",
	"--setting-sources", "",
	"--disable-slash-commands",
	"--no-session-persistence",
	"--no-chrome",
];

/** Sign-in or usage limits: nothing after this can be measured. */
export class Stopped extends Error {}

/** The person's shell without what an enclosing Claude session adds, which would change how this one behaves. */
function cleanEnv() {
	const kept = Object.entries(process.env).filter(([name]) => !/^(CLAUDE|AI_AGENT$|MCP_|TART_|GIZMO_)/.test(name));
	return { ...Object.fromEntries(kept), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
}

/** Runs one prompt and gives back what it cost and said. Throws Stopped when Claude can't be used at all. */
export async function runAgent({ server, blocked }, prompt, transcript) {
	const scratch = mkdtempSync(join(tmpdir(), "agent-bench-"));
	const cwd = join(scratch, "empty");
	mkdirSync(cwd);
	const config = join(scratch, "mcp.json");
	writeFileSync(config, JSON.stringify({ mcpServers: { [SERVER]: server } }));
	const startedAt = performance.now();
	const child = spawn("claude", ["-p", ...FLAGS, ...(blocked.length > 0 ? ["--disallowedTools", blocked.map((name) => PREFIX + name).join(",")] : []), "--mcp-config", config], { cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
	child.stdin.end(prompt);
	const lines = [];
	let errors = "";
	let timedOut = false;
	child.stderr.on("data", (chunk) => (errors += chunk));
	createInterface({ input: child.stdout }).on("line", (line) => {
		try {
			lines.push({ at: Math.round(performance.now() - startedAt), ...JSON.parse(line) });
		} catch {
			errors += `${line}\n`;
		}
	});
	const timer = setTimeout(() => {
		timedOut = true;
		// The product's server is a child of Claude's, and would otherwise live on.
		spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
	}, MAX_MINUTES * 60_000);
	await new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("close", resolve);
	});
	clearTimeout(timer);
	const wallMs = Math.round(performance.now() - startedAt);
	writeFileSync(transcript, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
	return { wallMs, ...digest(lines, { timedOut, errors }) };
}

const LIMITED = /usage limit|rate limit|hit your limit|log ?in|sign ?in|authenticat|credit balance|unauthori[sz]ed/i;

/** The numbers in a transcript. Also reads one back from its file. */
export function digest(lines, { timedOut = false, errors = "" } = {}) {
	const result = lines.findLast((line) => line.type === "result");
	const init = lines.find((line) => line.type === "system" && line.subtype === "init");
	if (!result) {
		if (timedOut) return { infra: "ran past the time limit", ...costs(lines, undefined) };
		if (LIMITED.test(errors)) throw new Stopped(errors.trim().slice(0, 300));
		return { infra: `Claude ended without a result: ${errors.trim().slice(0, 300)}`, ...costs(lines, undefined) };
	}
	const text = result.result ?? "";
	if ([401, 403, 429].includes(result.api_error_status) || (result.is_error && LIMITED.test(text))) throw new Stopped(text.slice(0, 300) || `the API answered ${result.api_error_status}`);
	const offered = init?.tools ?? [];
	const isAsMeant = offered.some((name) => name.startsWith(PREFIX)) && offered.every((name) => name === SEARCH || name.startsWith(PREFIX));
	const infra = !isAsMeant
		? `Claude had the tools [${offered.join(", ")}] and not just the product's`
		: result.is_error && result.subtype !== "error_max_turns" ? `Claude failed: ${text.slice(0, 200) || result.subtype}` : undefined;
	return { infra, ranOut: result.subtype === "error_max_turns", text, ...costs(lines, result) };
}

function costs(lines, result) {
	const uses = new Map();
	const first = lines.find((line) => line.type === "assistant")?.message.usage;
	let toolMs = 0;
	let toolErrors = 0;
	let searches = 0;
	let pictures = 0;
	let replyChars = 0;
	for (const line of lines) {
		for (const block of Array.isArray(line.message?.content) ? line.message.content : []) {
			if (block.type === "tool_use" && block.name === SEARCH) searches += 1;
			else if (block.type === "tool_use") uses.set(block.id, line.at);
			if (block.type !== "tool_result" || !uses.has(block.tool_use_id)) continue;
			toolMs += line.at - uses.get(block.tool_use_id);
			if (Array.isArray(block.content)) pictures += block.content.filter((item) => item.type === "image").length;
			if (block.is_error) toolErrors += 1;
			replyChars += typeof block.content === "string" ? block.content.length : (block.content ?? []).reduce((sum, item) => sum + (item.text?.length ?? 0), 0);
		}
	}
	const usage = result?.usage ?? {};
	const input = usage.input_tokens ?? 0;
	const cacheRead = usage.cache_read_input_tokens ?? 0;
	const cacheWrite = usage.cache_creation_input_tokens ?? 0;
	return {
		durationMs: result?.duration_ms,
		apiMs: result?.duration_api_ms,
		toolMs,
		turns: result?.num_turns,
		calls: uses.size,
		searches,
		pictures,
		toolErrors,
		replyChars,
		inputTotal: input + cacheRead + cacheWrite,
		input,
		cacheRead,
		cacheWrite,
		output: usage.output_tokens,
		upFront: first && first.input_tokens + first.cache_read_input_tokens + first.cache_creation_input_tokens,
		costUsd: result?.total_cost_usd,
		coldCostUsd: result && result.total_cost_usd + ((first?.cache_read_input_tokens ?? 0) * (PRICE.write - PRICE.read)) / 1e6,
	};
}
