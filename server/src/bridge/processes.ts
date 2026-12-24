import { execFile } from "node:child_process";
import type { IncomingMessage as HttpRequest } from "node:http";
import { promisify } from "node:util";

/** Which process is on the other end of a connection. Behind an interface so tests can stand in for the OS. */
export interface ProcessTable {
	pidOf(request: HttpRequest): Promise<number | undefined>;
	parentOf(pid: number): Promise<number | undefined>;
}

const run = promisify(execFile);
const OPTIONS = { timeout: 2_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };

/** Finds the row whose near end is the caller's port and whose far end is ours; our own row is the reverse. */
export function pidFromNetstat(output: string, theirs: number, ours: number): number | undefined {
	for (const line of output.split("\n")) {
		const [protocol, near, far, , pid] = line.trim().split(/\s+/);
		if (protocol === "TCP" && near?.endsWith(`:${theirs}`) && far?.endsWith(`:${ours}`)) return toPid(pid);
	}
	return undefined;
}

export function pidFromLsof(output: string, theirs: number, ours: number): number | undefined {
	let pid: string | undefined;
	for (const line of output.split("\n")) {
		if (line.startsWith("p")) pid = line.slice(1);
		if (line.startsWith("n") && new RegExp(`:${theirs}->.*:${ours}$`).test(line)) return toPid(pid);
	}
	return undefined;
}

function toPid(text: string | undefined): number | undefined {
	const pid = Number(text?.trim());
	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

async function output(command: string, args: string[]): Promise<string> {
	try {
		return (await run(command, args, OPTIONS)).stdout;
	} catch {
		return "";
	}
}

export const systemProcesses: ProcessTable = {
	async pidOf(request) {
		const { remotePort: theirs, localPort: ours } = request.socket;
		if (!theirs || !ours) return undefined;
		if (process.platform === "win32") return pidFromNetstat(await output("netstat", ["-ano", "-p", "TCP"]), theirs, ours);
		return pidFromLsof(await output("lsof", ["-nP", `-iTCP:${theirs}`, "-sTCP:ESTABLISHED", "-Fpn"]), theirs, ours);
	},
	async parentOf(pid) {
		if (process.platform !== "win32") return toPid(await output("ps", ["-o", "ppid=", "-p", String(pid)]));
		const query = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ParentProcessId`;
		return toPid(await output("powershell", ["-NoProfile", "-NonInteractive", "-Command", query]));
	},
};
