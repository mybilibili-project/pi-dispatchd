import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/store.js";
import { createServer } from "../src/server.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "dispatchd-"));

async function start() {
	const store = new Store(tmp());
	const server = createServer({ store, log: () => {} });
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const base = `http://127.0.0.1:${server.address().port}`;
	return { store, server, base };
}

const post = (base, p, body) =>
	fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("report → tasks → abort 命令通道", async () => {
	const { server, base } = await start();
	try {
		let res = await post(base, "/api/report", {
			name: "pi-a",
			event: "tool_start",
			toolName: "bash",
			cwd: "/work/x",
			agent: "pi",
		});
		assert.equal(res.status, 200);

		res = await fetch(base + "/api/tasks");
		const { tasks } = await res.json();
		assert.equal(tasks.length, 1);
		assert.equal(tasks[0].tool.name, "bash");

		res = await post(base, "/api/tasks/pi-a/abort", {});
		assert.equal((await res.json()).queued, 1);

		res = await fetch(base + "/api/commands?name=pi-a");
		const { commands } = await res.json();
		assert.equal(commands[0].action, "abort");

		// 取走即清空
		res = await fetch(base + "/api/commands?name=pi-a");
		assert.deepEqual((await res.json()).commands, []);
	} finally {
		server.close();
	}
});

test("坏 body 返回 400，不崩", async () => {
	const { server, base } = await start();
	try {
		const res = await fetch(base + "/api/report", { method: "POST", body: "not json" });
		assert.equal(res.status, 400);
		assert.equal((await res.json()).ok, false);
	} finally {
		server.close();
	}
});

test("healthz 可用", async () => {
	const { server, base } = await start();
	try {
		const res = await fetch(base + "/healthz");
		assert.equal((await res.json()).ok, true);
	} finally {
		server.close();
	}
});
