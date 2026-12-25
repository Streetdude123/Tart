// Serves a project to Studio with the game's own Rogen or Rojo, or finds the server that does already.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { config, log } from "../config.js";
import { CREATE, isAlive, isSame, isStudio, listProcesses, powershell, processesConnectedTo, quoted, sleep, type Started } from "./processes.js";

const ROGEN = "default.rogen.json";
const ROJO = "default.project.json";
/** Rojo's own, for a project that names none. */
const ROJO_PORT = 34872;
/** In the state folder: the servers Tart started. */
const RECORD = "serving.json";
const outputOf = (project: string) => join(config.stateDir, `serving-${createHash("sha256").update(key(project)).digest("hex").slice(0, 8)}.log`);
const LOOK_EVERY_MS = 50;
const ANSWERS_WITHIN_MS = 1_000;

/** Which project a chat means, for the bridge, which knows neither its folder nor its tools. */
export interface Project {
	/** Its default.rogen.json, or its .project.json. */
	config: string;
	/** Where that chat finds its tools. */
	tools?: string;
}

export interface Serving {
	port: number;
	/** What the server calls the project. */
	name: string;
}

interface Server extends Serving, Started {
	config: string;
	/** The windows it was started for, by their sessions. */
	windows: string[];
}

export const key = (path: string) => resolve(path).replaceAll("\\", "/").toLowerCase();
export const folderOf = (project: string) => dirname(project);

/** The project that `asked` means to a client in `folder`, or the nearest one there or above. Its files may never have been written: Rogen does that as it serves. */
export function findServable(asked?: string, folder = process.env.TART_PROJECT ? dirname(process.env.TART_PROJECT) : process.cwd()): Project | undefined {
	const inFolder = (at: string) => [ROGEN, ROJO].map((name) => join(at, name)).find((path) => existsSync(path));
	const tools = process.env.PATH;
	if (asked !== undefined) {
		const path = resolve(folder, asked);
		if (/^[\\/]{2}/.test(path)) throw new Error(`"${asked}" is on the network, and tart.sync takes projects of this computer`);
		const found = existsSync(path) && statSync(path).isDirectory() ? inFolder(path) : /\.(project|rogen)\.json$/i.test(path) && existsSync(path) ? path : undefined;
		if (!found) throw new Error(`There is no Rojo or Rogen project at ${path}`);
		return { config: found, tools };
	}
	for (let at = resolve(folder); ; at = dirname(at)) {
		const found = inFolder(at);
		if (found) return { config: found, tools };
		if (at === dirname(at)) return undefined;
	}
}

/** What a project's own file calls it, before anything serves it. */
export function nameOf(project: string): string | undefined {
	return (readConfig(project).name as string | undefined) ?? undefined;
}

function readConfig(project: string): Record<string, unknown> {
	try {
		return JSON.parse(readFileSync(project, "utf8")) as Record<string, unknown>;
	} catch {
		// It may have comments in it, or be wrong, which its own tool says better.
		return {};
	}
}

/** The name of the project that a Rojo server on this port serves, if there is one. */
export function askRojo(port: number): Promise<string | undefined> {
	return new Promise((done) => {
		const request = get({ host: "127.0.0.1", port, path: "/api/rojo", timeout: ANSWERS_WITHIN_MS }, (reply) => {
			const parts: Buffer[] = [];
			reply.on("data", (part: Buffer) => parts.push(part));
			reply.on("end", () => done(textAfter(Buffer.concat(parts), "projectName")));
			reply.on("error", () => done(undefined));
		});
		request.on("timeout", () => request.destroy());
		request.on("error", () => done(undefined));
	});
}

/** The text that a map packed as MessagePack has under `name`: https://github.com/msgpack/msgpack/blob/master/spec.md */
function textAfter(packed: Buffer, name: string): string | undefined {
	const found = packed.indexOf(name);
	if (found < 0) return undefined;
	const at = found + name.length;
	const kind = packed[at]!;
	const [size, from] = kind >> 5 === 0b101 ? [kind & 31, at + 1] : kind === 0xd9 ? [packed[at + 1]!, at + 2] : kind === 0xda ? [packed.readUInt16BE(at + 1), at + 3] : [0, at];
	return size > 0 ? packed.toString("utf8", from, from + size) : undefined;
}

const freePort = () =>
	new Promise<number>((done, fail) => {
		const probe = createServer();
		probe.once("error", fail);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as { port: number };
			probe.close(() => done(port));
		});
	});

/** Runs a command in `folder` that outlives this bridge, with all it says going to `output`. */
async function startApart(command: string, folder: string, output: string, tools: string | undefined): Promise<Started> {
	if (process.platform !== "win32") {
		const file = openSync(output, "w");
		const child = spawn("/bin/sh", ["-c", `exec ${command}`], { cwd: folder, detached: true, stdio: ["ignore", file, file], env: { ...process.env, PATH: tools } });
		closeSync(file);
		await new Promise((done, fail) => child.once("spawn", done).once("error", fail));
		child.unref();
		return { id: child.pid!, started: Date.now() };
	}
	// The paths go in as variables: cmd reads a & or a % in its own line as more than text.
	const answer = await powershell(`$variables = [string[]](Get-ChildItem env: | Where-Object Name -notin 'Path', 'TART_SAYS' | ForEach-Object { $_.Name + '=' + $_.Value }) + ${quoted(`Path=${tools ?? process.env.PATH ?? ""}`)} + ${quoted(`TART_SAYS=${output}`)}
$hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; CreateFlags = [uint32]16; EnvironmentVariables = [string[]]$variables }
$with = @{ CommandLine = ${quoted(`cmd /d /c ${command} > "%TART_SAYS%" 2>&1`)}; CurrentDirectory = ${quoted(folder)}; ProcessStartupInformation = $hidden }
$id = & { ${CREATE} }
$process = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
"$id " + $(if ($process) { ([DateTimeOffset]$process.CreationDate).ToUnixTimeMilliseconds() } else { 0 })`);
	const [id, started] = answer.trim().split(/\s+/).map(Number);
	return { id: id!, started: started! };
}

/** Ends a server that Tart started, with whatever it started itself, and nothing that has its number by now. */
async function endTree({ id, started }: Started): Promise<void> {
	if (process.platform !== "win32") {
		process.kill(-id);
		return;
	}
	const now = Number((await powershell(`Get-CimInstance Win32_Process -Filter "ProcessId=${id}" | ForEach-Object { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }`)).trim());
	if (isSame({ id, started }, { id, started: now })) await powershell(`$null = taskkill /PID ${id} /T /F`);
}

/** Whether a Studio is connected to this port. Rogen is as well, for as long as it serves. */
async function hasStudio(port: number): Promise<boolean> {
	if (process.platform !== "win32") return true;
	const [connected, processes] = await Promise.all([processesConnectedTo(port), listProcesses()]);
	const ids = new Set(connected.values());
	return processes.some((each) => isStudio(each) && ids.has(each.id));
}

/** What serving does to the machine and asks of it, for tests to stand in for. */
export const machine = { startApart, endTree, askRojo, freePort, isAlive, hasStudio, startsWithinMs: 60_000 };

interface Said {
	serving?: { project: string; port: number; alreadyRunning?: boolean };
	diagnostics?: { severity: string; code: string; message: string }[];
}

function linesOf(output: string): Said[] {
	return output.split("\n").flatMap((line) => {
		try {
			return [JSON.parse(line) as Said];
		} catch {
			return [];
		}
	});
}

export class Servers {
	private readonly path = join(config.stateDir, RECORD);
	private readonly starting = new Map<string, Promise<Serving>>();

	constructor(private readonly on: typeof machine = machine) {}

	private read(): Server[] {
		try {
			return JSON.parse(readFileSync(this.path, "utf8")) as Server[];
		} catch {
			return [];
		}
	}

	private write(servers: Server[]): void {
		mkdirSync(config.stateDir, { recursive: true });
		writeFileSync(`${this.path}.new`, JSON.stringify(servers));
		renameSync(`${this.path}.new`, this.path);
	}

	/** The server of this project: the one there is, or a new one. */
	serve(project: Project, isApart: boolean): Promise<Serving> {
		const own = key(project.config);
		const work = this.starting.get(own) ?? this.find(project, isApart).finally(() => this.starting.delete(own));
		this.starting.set(own, work);
		return work;
	}

	/** `isApart` for a worktree, whose project has the name of the one it was cut from. */
	private async find(project: Project, isApart: boolean): Promise<Serving> {
		const mine = this.read().find((server) => key(server.config) === key(project.config));
		if (mine && this.on.isAlive(mine.id)) {
			const name = await this.on.askRojo(mine.port);
			if (name !== undefined) return { port: mine.port, name };
		}
		// It says itself when another of its kind serves this very project.
		if (basename(project.config).endsWith(".rogen.json")) return this.start(project, "rogen");
		const { servePort } = readConfig(project.config);
		const port = typeof servePort === "number" ? servePort : ROJO_PORT;
		const name = await this.on.askRojo(port);
		if (name !== undefined && !isApart && name === nameOf(project.config)) return { port, name };
		return this.start(project, "rojo", name === undefined ? port : await this.on.freePort());
	}

	private async start(project: Project, tool: "rogen" | "rojo", port?: number): Promise<Serving> {
		const folder = folderOf(project.config);
		const file = basename(project.config);
		if (/["%!&|<>^\n]/.test(file)) throw new Error(`Tart can't serve a project file with that name: ${file}`);
		mkdirSync(config.stateDir, { recursive: true });
		const output = outputOf(project.config);
		rmSync(output, { force: true });
		const command = `${tool} serve "${file}"${tool === "rogen" ? " --json" : ""}${port === undefined ? "" : ` --port ${port}`}`;
		const started = await this.on.startApart(command, folder, output, project.tools);
		const said = () => (existsSync(output) ? readFileSync(output, "utf8") : "");
		const keep = (serving: Serving): Serving => {
			this.write([...this.read().filter((server) => key(server.config) !== key(project.config)), { ...serving, ...started, config: project.config, windows: [] }]);
			log(`serving ${project.config} on port ${serving.port}`);
			return serving;
		};
		for (const until = Date.now() + this.on.startsWithinMs; ; await sleep(LOOK_EVERY_MS)) {
			const isOver = !this.on.isAlive(started.id);
			if (tool === "rogen") {
				const lines = linesOf(said());
				const serving = lines.find((line) => line.serving)?.serving;
				// One that serves already is somebody else's.
				if (serving) return serving.alreadyRunning ? { port: serving.port, name: serving.project } : keep({ port: serving.port, name: serving.project });
				const errors = isOver ? lines.flatMap(({ diagnostics }) => diagnostics ?? []).filter(({ severity }) => severity === "error") : [];
				if (port === undefined && errors.some(({ code }) => code === "serve.portTaken")) return this.start(project, tool, await this.on.freePort());
				if (errors.length > 0) throw new Error(`rogen can't serve ${project.config}: ${errors.map(({ message }) => message).join("\n")}`);
			} else {
				const name = isOver ? undefined : await this.on.askRojo(port!);
				if (name !== undefined) return keep({ port: port!, name });
			}
			if (isOver) throw new Error(`${tool} can't serve ${project.config}: ${said().trim().slice(-1_000) || "it ended without a word"}`);
			if (Date.now() > until) {
				await this.on.endTree(started);
				throw new Error(`${tool} serve said nothing in ${this.on.startsWithinMs / 1_000} s: ${said().trim().slice(-1_000)}`);
			}
		}
	}

	/** Notes that this window uses the server, if it is one of Tart's. */
	usedBy(project: string, window: string): void {
		const servers = this.read();
		const mine = servers.find((server) => key(server.config) === key(project));
		if (!mine || mine.windows.includes(window)) return;
		mine.windows.push(window);
		this.write(servers);
	}

	/** Ends those of Tart's whose windows have all closed, unless some other Studio uses them. */
	async endUnused(isOpen: (window: string) => boolean): Promise<void> {
		for (const server of this.read()) {
			if (server.windows.length === 0 || server.windows.some(isOpen)) continue;
			if (this.on.isAlive(server.id)) {
				if (await this.on.hasStudio(server.port)) continue;
				await this.on.endTree(server);
				log(`stopped serving ${server.config}: its windows are closed`);
			}
			rmSync(outputOf(server.config), { force: true });
			this.write(this.read().filter((each) => !isSame(each, server)));
		}
	}
}
