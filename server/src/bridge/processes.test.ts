import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { it } from "node:test";
import { pidFromLsof, pidFromNetstat, systemProcesses } from "./processes.js";

it("picks the caller's row, not our own end of the same connection", () => {
	const netstat = [
		"  Proto  Local Address          Foreign Address        State           PID",
		"  TCP    127.0.0.1:8791         0.0.0.0:0              LISTENING       50",
		"  TCP    127.0.0.1:8791         127.0.0.1:61234        ESTABLISHED     50",
		"  TCP    127.0.0.1:61234        127.0.0.1:443          ESTABLISHED     60",
		"  TCP    127.0.0.1:61234        127.0.0.1:8791         ESTABLISHED     70",
	].join("\r\n");
	assert.equal(pidFromNetstat(netstat, 61234, 8791), 70);
	assert.equal(pidFromNetstat(netstat, 1234, 8791), undefined);

	const lsof = "p50\nf20\nn127.0.0.1:8791->127.0.0.1:61234\np70\nf9\nn127.0.0.1:61234->127.0.0.1:8791\n";
	assert.equal(pidFromLsof(lsof, 61234, 8791), 70);
});

it("asks this machine and gets the right process", { skip: !["win32", "darwin"].includes(process.platform) }, async () => {
	const server = createServer((req, res) => {
		void systemProcesses.pidOf(req).then((pid) => res.end(String(pid)));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const seen = await new Promise<string>((resolve) => {
		request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1" }, (res) => {
			res.setEncoding("utf8").once("data", resolve);
		}).end();
	});
	server.close();
	assert.equal(seen, String(process.pid));
	assert.equal(await systemProcesses.parentOf(process.pid), process.ppid);
});
