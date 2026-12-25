import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findProject } from "./rojo.js";

const OWN_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const START = "<!-- tart:start";
const END = "<!-- tart:end -->";

/** One more whenever the block changes, so that of two people on one game, the older Tart leaves the newer one's block alone. */
export const REVISION = 2;

/** Every session in the game pays for this text, so each guide gets one line. */
export const AGENTS_BLOCK = `${START} ${REVISION} (Tart keeps this block up to date, so keep your own notes outside it) -->
## Roblox Studio, through Tart

Tart's \`execute\` tool reads, edits, playtests and captures the open Studio place. Do a whole job in one call and return only the answer. \`tart.help("<tool>")\` gives a tool's arguments.

Use Tart for what needs live Studio. When the project's files or an \`export_rbxm\` file can answer, these are quicker if installed: \`r-engine\` runs game code, \`r-interface\` draws UI, \`r-object\` draws models. Confirm the final result in Studio.

When the game is laggy and the cause isn't known, start with \`tart.profile_scripts({})\` while it lags.

Before a job below, read its guide with \`tart.help("<guide>")\`, or load it as a skill if you have it:

- \`tart-build\`: maps, buildings, props and scenery
- \`tart-ui\`: menus, HUDs and components, as UI Labs stories
- \`tart-styling\`: StyleSheets, tokens and themes
- \`tart-icons\`: icons, textures and other images
- \`tart-visual-loop\`: matching UI or icons to a reference
- \`tart-polish\`: player feedback, effects and a quality review
- \`tart-timeline\`: playtests with timing, input or several players
- \`tart-debugging\`: live game state, remote traffic and remote security
- \`tart-optimization\`: lag, stutter, slow scripts and memory
- \`tart-code-orchestration\`: splitting work between agents
${END}`;

/** Claude Code skips AGENTS.md when it finds a CLAUDE.md here or above: https://code.claude.com/docs/en/memory.md */
function isHiddenFromClaude(folder: string, agentsFile: string): boolean {
	const inFolder = (at: string) => [join(at, "CLAUDE.md"), join(at, ".claude", "CLAUDE.md")].filter((path) => existsSync(path));
	const reads = (path: string) => realpathSync(path) === realpathSync(agentsFile) || /@\S*AGENTS\.md/.test(readFileSync(path, "utf8"));
	if (inFolder(folder).some(reads)) return false;
	for (let at = folder; ; at = dirname(at)) {
		if (inFolder(at).some((path) => path !== join(homedir(), ".claude", "CLAUDE.md"))) return true;
		if (at === dirname(at)) return false;
	}
}

interface AgentsFile {
	path: string;
	text: string;
	/** Where Tart's block is, if there is one. */
	block?: { start: number; end: number; revision: number };
}

function readAgents(path: string): AgentsFile {
	const bytes = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
	const text = bytes.toString("utf8");
	if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error(`${path} isn't UTF-8 text. Save it as UTF-8 and run init again.`);

	const start = text.indexOf(START);
	const end = text.indexOf(END, start);
	if (start < 0 && end < 0) return { path, text };
	if (start < 0 || end < 0 || text.indexOf(START, start + 1) > start) {
		throw new Error(`${path} should have one "${START}" and one "${END}" after it. Remove what is left of Tart's block and run init again.`);
	}
	const revision = Number(/^ (\d+)/.exec(text.slice(start + START.length))?.[1] ?? 1);
	return { path, text, block: { start, end: end + END.length, revision } };
}

/** Returns whether the file changed. */
function putBlock({ path, text, block }: AgentsFile): boolean {
	const newline = text.includes("\r\n") ? "\r\n" : "\n";
	const current = AGENTS_BLOCK.replaceAll("\n", newline);
	const own = text.trimEnd();
	const after = block ? text.slice(0, block.start) + current + text.slice(block.end) : `${own}${own ? newline + newline : ""}${current}${newline}`;
	if (after === text) return false;

	// An agent that starts right now may be reading it, and it can be a link to the real one.
	const file = existsSync(path) ? realpathSync(path) : path;
	const staged = `${file}.${process.pid}.new`;
	try {
		writeFileSync(staged, after);
		renameSync(staged, file);
	} finally {
		rmSync(staged, { force: true });
	}
	return true;
}

/** Puts Tart's block in a game's AGENTS.md, or brings the one there up to date. Returns what to tell the person. */
export function initProject(asked: string): string {
	const folder = resolve(asked);
	if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`There is no folder ${folder}.`);
	if (realpathSync(folder) === realpathSync(OWN_FOLDER)) throw new Error("This is Tart's own folder. Run init in your game's folder.");

	const agents = readAgents(join(folder, "AGENTS.md"));
	const { path, block } = agents;
	if (block && block.revision > REVISION) throw new Error(`Tart's block in ${path} is from a newer Tart than this one. Update Tart.`);

	const verb = block ? "Updated Tart's block in" : "Added Tart's block to";
	const done = putBlock(agents) ? `${verb} ${path}.` : `Tart's block in ${path} is already up to date.`;
	if (!isHiddenFromClaude(folder, path)) return done;
	return `${done}\nClaude Code won't read it yet, as it finds a CLAUDE.md first. Add the line "@AGENTS.md" to ${join(folder, "CLAUDE.md")}.`;
}

/** The AGENTS.md files that an agent starting in `folder` can be reading, nearest first and none above its repository. */
function* agentsAbove(folder: string): Generator<string> {
	for (let at = resolve(folder); ; at = dirname(at)) {
		const path = join(at, "AGENTS.md");
		if (existsSync(path)) yield path;
		if (existsSync(join(at, ".git")) || at === dirname(at)) return;
	}
}

/** What to tell an agent whose game init never ran in, or nothing. */
export function setupTip(project = findProject()): string | undefined {
	if (!project) return undefined;
	const folder = dirname(project);
	if (realpathSync(folder) === realpathSync(OWN_FOLDER)) return undefined;
	for (const path of agentsAbove(folder)) if (readFileSync(path, "utf8").includes(START)) return undefined;
	const quoted = (path: string) => `"${path.replaceAll("\\", "/")}"`;
	return `this game isn't set up for Tart. Run this once, and tell the user: node ${quoted(join(OWN_FOLDER, "server", "dist", "index.js"))} init ${quoted(folder)}. It adds a short part on Tart to AGENTS.md, which subagents read too.`;
}

/**
 * Brings the block that init put in the game an agent starts in up to date, looking no higher than its repository. The
 * agent may have read the old one by then, so this returns what to tell it.
 */
export function refreshProject(folder: string): string | undefined {
	for (const path of agentsAbove(folder)) {
		const agents = readAgents(path);
		if (!agents.block) continue;
		if (agents.block.revision >= REVISION) return undefined;
		putBlock(agents);
		return `The part on Tart in ${agents.path} was an older Tart's and has just been replaced. Go by this:\n\n${AGENTS_BLOCK.split("\n").slice(1, -1).join("\n")}`;
	}
	return undefined;
}
