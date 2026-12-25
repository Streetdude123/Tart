import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".claude", "skills");

export const guideNames = (): string[] => (existsSync(FOLDER) ? readdirSync(FOLDER).filter((name) => existsSync(join(FOLDER, name, "SKILL.md"))) : []);

/** A guide such as "tart-ui", or a file it links to such as "tart-ui/references/path2d.md". */
export function readGuide(asked: string): string | undefined {
	const [name = "", ...rest] = asked.replace(/#.*$/, "").split(/[\\/]+/).filter(Boolean);
	if (!guideNames().includes(name)) return undefined;
	const path = join(FOLDER, name, ...(rest.length > 0 ? rest : ["SKILL.md"]));
	if (!path.startsWith(FOLDER + sep) || !existsSync(path)) return undefined;
	const shown = relative(FOLDER, path).replaceAll(sep, "/");
	if (statSync(path).isDirectory()) return readdirSync(path).map((file) => `${shown}/${file}`).join("\n");

	const text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
	if (rest.length > 0) return text;
	return `Its links are files in ${dirname(path)}. Read one there, or with tart.help("${name}/<link>").\n\n${text.replace(/^---\n.*?\n---\n+/s, "")}`;
}
