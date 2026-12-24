#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { WebSocketServer } from "ws";
import { BridgeLink, type Attempt } from "./bridge-link.js";
import { build } from "./build-stamp.js";
import { config, log } from "./config.js";
import { loadOrCreateToken } from "./auth.js";
import { Manifest } from "./manifest.js";
import { SessionRegistry } from "./bridge/registry.js";
import { startBridge } from "./bridge/server.js";
import { localService, startMcp, type ToolService } from "./mcp.js";
import { connectProxy } from "./proxy.js";
import { isApplyingServerUpdate } from "./server-update.js";

const CONNECT_DELAY_MS = 100;
const SPAWN_CONNECT_ATTEMPTS = 50;
// A bridge that restarts itself is back within about a second, so give it that before starting another.
const RETURN_CONNECT_ATTEMPTS = 15;
const WMI_SPAWN_TIMEOUT_MS = 15_000;
const BUILD_CHECK_MS = 5_000;

function readBridgePid(): number | undefined {
	try {
		const pid = Number(readFileSync(config.bridgePidPath, "utf8").trim());
		return Number.isInteger(pid) && pid > 0 ? pid : undefined;
	} catch {
		return undefined;
	}
}

function writeBridgePid(): void {
	try {
		mkdirSync(dirname(config.bridgePidPath), { recursive: true });
		writeFileSync(config.bridgePidPath, `${process.pid}\n`);
	} catch (err) {
		log("couldn't write bridge pid file:", (err as Error).message);
	}
}

function clearBridgePid(): void {
	try {
		if (readBridgePid() === process.pid) {
			rmSync(config.bridgePidPath, { force: true });
		}
	} catch {
		// already gone
	}
}

function stopBridge(): boolean {
	const pid = readBridgePid();
	if (!pid) {
		rmSync(config.bridgePidPath, { force: true });
		return false;
	}
	try {
		process.kill(pid);
		log(`stopped Gizmo bridge (pid ${pid})`);
		rmSync(config.bridgePidPath, { force: true });
		return true;
	} catch (err) {
		log(`bridge pid ${pid} was not running: ${(err as Error).message}`);
		rmSync(config.bridgePidPath, { force: true });
		return false;
	}
}

/** Runs only the WebSocket bridge on ws://127.0.0.1:<port>, independent of any MCP client's stdio. */
async function runBridgeDaemon(): Promise<void> {
	loadOrCreateToken();
	const manifest = new Manifest();
	manifest.load();
	const registry = new SessionRegistry(manifest);
	const local = localService(registry);

	let bridge: WebSocketServer;
	try {
		bridge = await startBridge(registry, local);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
			// Another bridge already owns the port — nothing to do.
			process.exit(0);
		}
		throw err;
	}

	writeBridgePid();
	log(`bridge daemon pid ${process.pid} ready on ws://${config.host}:${config.port}`);

	const shutdown = () => {
		clearBridgePid();
		process.exit(0);
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
	process.on("exit", clearBridgePid);
	restartOnNewBuild(registry, bridge);
}

/**
 * Only the bridge decides when it restarts: it alone knows whether a playtest is running, and the
 * sessions sharing it can be from different builds.
 */
function restartOnNewBuild(registry: SessionRegistry, bridge: WebSocketServer): void {
	const timer = setInterval(() => {
		if (!build.isReplaced() || registry.isBusy() || isApplyingServerUpdate()) return;

		clearInterval(timer);
		log("dist/ holds a different build — restarting the bridge");
		clearBridgePid();
		bridge.once("close", () => void spawnBridgeDaemon().finally(() => process.exit(0)));
		bridge.close();
		for (const client of bridge.clients) client.terminate();
	}, BUILD_CHECK_MS);
}

// `detached` alone isn't enough on Windows: MCP hosts end a conversation by killing its whole process
// tree, which includes the bridge. A process created through WMI has no parent in that tree.
const WMI_SPAWN_SCRIPT = `
$ErrorActionPreference = 'Stop'
$variables = [string[]](Get-ChildItem env: | Where-Object Name -ne 'GIZMO_BRIDGE_COMMAND' | ForEach-Object { $_.Name + '=' + $_.Value })
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; EnvironmentVariables = $variables }
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:GIZMO_BRIDGE_COMMAND; ProcessStartupInformation = $startup }
if ($result.ReturnValue -ne 0) { throw "Win32_Process.Create returned $($result.ReturnValue)" }
$result.ProcessId
`;

async function spawnBridgeOutsideTree(entry: string): Promise<void> {
	const { stdout } = await promisify(execFile)(
		"powershell.exe",
		["-NoProfile", "-NonInteractive", "-Command", WMI_SPAWN_SCRIPT],
		{
			env: { ...process.env, GIZMO_BRIDGE_COMMAND: `"${process.execPath}" "${entry}" --bridge` },
			timeout: WMI_SPAWN_TIMEOUT_MS,
			windowsHide: true,
		},
	);
	log(`spawned Gizmo bridge daemon outside the client's process tree (pid ${stdout.trim()})`);
}

async function spawnBridgeDaemon(): Promise<void> {
	const entry = fileURLToPath(import.meta.url);
	if (process.platform === "win32") {
		try {
			await spawnBridgeOutsideTree(entry);
			return;
		} catch (err) {
			log("couldn't start the bridge through WMI, starting it as a child instead:", (err as Error).message);
		}
	}
	const child = spawn(process.execPath, [entry, "--bridge"], {
		detached: true,
		stdio: "ignore",
		windowsHide: true,
		env: process.env,
	});
	child.unref();
	log(`spawned detached Gizmo bridge daemon (pid ${child.pid ?? "?"})`);
}

async function connectWithin(attempts: number, onLost: () => void): Promise<ToolService> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await connectProxy(onLost);
		} catch (err) {
			if (attempt >= attempts) throw err;
			await new Promise((resolve) => setTimeout(resolve, CONNECT_DELAY_MS));
		}
	}
}

/**
 * Every MCP client spawns its own Gizmo process, while one detached --bridge daemon owns the port, so
 * Studio stays connected when a client restarts. This finds that daemon, or starts it, or stands in for it.
 */
async function attachToBridge({ again, onLost }: Attempt, serveHere: () => Promise<ToolService>): Promise<ToolService> {
	try {
		return await connectWithin(again && config.autoDaemon ? RETURN_CONNECT_ATTEMPTS : 1, onLost);
	} catch {
		// Nothing is listening yet.
	}
	if (config.autoDaemon) {
		try {
			await spawnBridgeDaemon();
			return await connectWithin(SPAWN_CONNECT_ATTEMPTS, onLost);
		} catch (err) {
			log("couldn't reach a detached bridge daemon, serving the bridge from this process:", (err as Error).message);
		}
	}
	return serveHere();
}

async function main(): Promise<void> {
	if (process.argv.includes("--stop-bridge")) {
		stopBridge();
		return;
	}
	if (process.argv.includes("--bridge")) {
		await runBridgeDaemon();
		return;
	}

	loadOrCreateToken();

	const manifest = new Manifest();
	manifest.load();
	const registry = new SessionRegistry(manifest);
	const local = localService(registry);

	const link = new BridgeLink((attempt) =>
		attachToBridge(attempt, async () => {
			await startBridge(registry, local);
			return local;
		}),
	);
	await startMcp(link);
	await link.ready();
	log(`token at ${config.tokenPath}, cached tools at ${config.manifestPath}`);

	const shutdown = () => process.exit(0);
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

main().catch((err) => {
	log("failed to start:", err);
	process.exit(1);
});
