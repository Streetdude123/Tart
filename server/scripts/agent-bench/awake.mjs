// Keeps the display on while a benchmark runs: Studio draws nothing without one, and then no click lands and no picture comes.

import { spawn } from "node:child_process";

const KEEP_ON = `Add-Type -Name Power -Namespace Bench -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void][Bench.Power]::SetThreadExecutionState([uint32]"0x80000003")
[void][Console]::In.ReadLine()`;

/** Until the function it gives back is called, or this process ends. */
export function keepAwake() {
	if (process.platform !== "win32") return () => {};
	const child = spawn("powershell", ["-NoProfile", "-Command", KEEP_ON], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
	child.unref();
	return () => child.stdin.end();
}
