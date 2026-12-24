import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BridgeLink, LostError, NotSentError, RefusedError, type Attempt } from "./bridge-link.js";
import { codeModeService } from "./codemode/service.js";
import type { ToolService } from "./mcp.js";

function backendNamed(name: string, call?: ToolService["call"]): ToolService {
	return {
		list: () => [],
		call: call ?? (async () => ({ content: [{ type: "text", text: name }] })),
		onChanged: () => {},
		offChanged: () => {},
	};
}

function answeredBy(result: Awaited<ReturnType<ToolService["call"]>>): unknown {
	return (result.content[0] as { text?: string }).text;
}

describe("BridgeLink", () => {
	it("holds a call made while the bridge is away, and gives it to the one that comes back", async () => {
		const attempts: Attempt[] = [];
		let comeBack!: (backend: ToolService) => void;
		const link = new BridgeLink((attempt) => {
			attempts.push(attempt);
			if (attempts.length === 1) return Promise.resolve(backendNamed("first"));
			return new Promise((resolve) => (comeBack = resolve));
		});
		assert.equal(answeredBy(await link.call("x", {})), "first");

		attempts[0]!.onLost();
		attempts[0]!.onLost();
		const waiting = link.call("x", {});
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(attempts.map((attempt) => attempt.again), [false, true]);
		comeBack(backendNamed("second"));
		assert.equal(answeredBy(await waiting), "second");
	});

	it("gives a call up soon when the refusal comes while it already waits", async () => {
		const link = new BridgeLink(
			async ({ again }) => {
				await new Promise((resolve) => (again ? undefined : setTimeout(resolve, 20)));
				throw new RefusedError("invalid token");
			},
			{ retryMs: 50, readyTimeoutMs: 5_000 },
		);
		const asked = Date.now();
		await assert.rejects(link.call("x", {}), /invalid token/);
		assert.ok(Date.now() - asked < 2_500, "it waited as if the bridge were on its way");
	});

	it("sends a call again only when it never left", async () => {
		let sent = 0;
		const failing = (error: Error, lose: () => void) =>
			backendNamed("lost", async () => {
				sent += 1;
				lose();
				throw error;
			});
		const linkThatFails = (error: Error) => {
			let attached = 0;
			return new BridgeLink(async ({ onLost }) => (attached++ === 0 ? failing(error, onLost) : backendNamed("next")));
		};

		assert.equal(answeredBy(await linkThatFails(new NotSentError("closed")).call("x", {})), "next");
		await assert.rejects(linkThatFails(new Error("may have run")).call("x", {}), /may have run/);
		assert.equal(sent, 2);
	});

	it("asks for the list again when the bridge is lost while listing, and once only when there is none", async () => {
		let attached = 0;
		const link = new BridgeLink(async ({ onLost }) => {
			const backend = backendNamed("x");
			if (attached++ > 0) return backend;
			return { ...backend, list: async () => { onLost(); throw new LostError("lost"); } };
		}, { retryMs: 1 });
		assert.ok(await link.list());

		const none = codeModeService(new BridgeLink(({ again }) => (again ? new Promise(() => {}) : Promise.reject(new Error("none"))), { retryMs: 5, readyTimeoutMs: 1_000 }));
		const asked = Date.now();
		assert.equal((await none.call("execute", { code: "return tart.places()" })).isError, true);
		assert.ok(Date.now() - asked < 1_900, "it waited twice");
	});

	it("keeps trying after a failed or already lost attempt, and says so when that takes too long", async () => {
		let attempts = 0;
		const link = new BridgeLink(
			async ({ onLost }) => {
				attempts += 1;
				if (attempts === 1) throw new Error("refused");
				if (attempts === 2) onLost();
				return backendNamed(`attempt ${attempts}`);
			},
			{ retryMs: 1 },
		);
		assert.equal(answeredBy(await link.call("x", {})), "attempt 3");

		const stuck = new BridgeLink(() => new Promise(() => {}), { readyTimeoutMs: 20 });
		await assert.rejects(stuck.call("x", {}), /Nothing was sent to Studio/);
		const refused = new BridgeLink(({ again }) => (again ? new Promise(() => {}) : Promise.reject(new Error("invalid token"))), { retryMs: 1, readyTimeoutMs: 20 });
		await assert.rejects(refused.call("x", {}), /: invalid token\. Nothing was sent to Studio/);
	});
});
