import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OWN_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const START = "<!-- tart:start";
const END = "<!-- tart:end -->";

/** Every session in the game pays for this text, so each guide gets one line. */
export const AGENTS_BLOCK = `${START} (Tart's init rewrites this block, so keep your own notes outside it) -->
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
- \`tart-headless\`: many repeatable playtests without Studio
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

/** Puts Tart's block in a game's AGENTS.md, or brings the one there up to date. Returns what to tell the person. */
export function initProject(asked: string): string {
	const folder = resolve(asked);
	if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`There is no folder ${folder}.`);
	if (realpathSync(folder) === realpathSync(OWN_FOLDER)) throw new Error("This is Tart's own folder. Run init in your game's folder.");

	const path = join(folder, "AGENTS.md");
	const bytes = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
	const before = bytes.toString("utf8");
	if (!Buffer.from(before, "utf8").equals(bytes)) throw new Error(`${path} isn't UTF-8 text. Save it as UTF-8 and run init again.`);

	const start = before.indexOf(START);
	const end = before.indexOf(END, start);
	if ((start < 0) !== (end < 0) || before.indexOf(START, start + 1) > start) {
		throw new Error(`${path} should have one "${START}" and one "${END}" after it. Remove what is left of Tart's block and run init again.`);
	}

	const newline = before.includes("\r\n") ? "\r\n" : "\n";
	const block = AGENTS_BLOCK.replaceAll("\n", newline);
	const own = before.trimEnd();
	const after = start < 0 ? `${own}${own ? newline + newline : ""}${block}${newline}` : before.slice(0, start) + block + before.slice(end + END.length);
	if (after !== before) writeFileSync(path, after);

	const done = after === before ? `Tart's block in ${path} is already up to date.` : `${start < 0 ? "Added Tart's block to" : "Updated Tart's block in"} ${path}.`;
	if (!isHiddenFromClaude(folder, path)) return done;
	return `${done}\nClaude Code won't read it yet, as it finds a CLAUDE.md first. Add the line "@AGENTS.md" to ${join(folder, "CLAUDE.md")}.`;
}
