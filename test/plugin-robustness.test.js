// plugin-robustness.test.js —— 扩展在坏环境里绝不能弄崩 pi。
// 覆盖：调度台没起、调度台返回 500、abort 撞 stale ctx、事件洪峰。
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { bootDaemon, freePort, get, post, waitFor, sleep } from "./helpers/server.js";
import { makeFakePi } from "./helpers/fake-pi.js";

let n = 0;
const load = async () => (await import(`../plugins/pi/pi-supervisor/index.ts?r=${++n}`)).default;

const cleanups = [];
after(async () => {
	for (const fn of cleanups) await fn().catch(() => {});
});

test("调度台没起：所有事件静默失败，不抛", async () => {
	const port = await freePort();
	process.env.SUPERVISOR_URL = `http://127.0.0.1:${port}`;
	process.env.SUPERVISOR_NAME = "pi-down";
	process.env.SUPERVISOR_POLL_MS = "20";

	const plugin = await load();
	const fake = makeFakePi();
	plugin(fake.pi);

	await assert.doesNotReject(async () => {
		await fake.fire("session_start");
		await fake.fire("tool_execution_start", { toolCallId: "c", toolName: "bash" });
		await sleep(120);
		await fake.fire("tool_execution_end", { toolCallId: "c" });
		await fake.fire("agent_settled", {});
	});
});

test("调度台返回 500 / 非 JSON：静默失败，不抛", async () => {
	const srv = http.createServer((req, res) => {
		if (req.url === "/api/report") {
			res.writeHead(500, { "content-type": "text/html" });
			res.end("<h1>boom</h1>");
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise((r) => srv.listen(0, "127.0.0.1", r));
	cleanups.push(() => new Promise((r) => srv.close(r)));

	process.env.SUPERVISOR_URL = `http://127.0.0.1:${srv.address().port}`;
	process.env.SUPERVISOR_NAME = "pi-500";
	process.env.SUPERVISOR_POLL_MS = "20";

	const plugin = await load();
	const fake = makeFakePi();
	plugin(fake.pi);

	await assert.doesNotReject(async () => {
		await fake.fire("session_start");
		await fake.fire("tool_execution_start", { toolCallId: "c", toolName: "bash" });
		await sleep(120);
	});
});

test("abort 撞 stale ctx：异常被吞掉，不崩", async () => {
	const d = await bootDaemon({ tickMs: 20 });
	cleanups.push(d.close);

	process.env.SUPERVISOR_URL = d.base;
	process.env.SUPERVISOR_NAME = "pi-stale";
	process.env.SUPERVISOR_POLL_MS = "20";

	const plugin = await load();
	const fake = makeFakePi();
	fake.setAbortThrows(true); // 模拟 stale ctx
	plugin(fake.pi);

	await fake.fire("session_start");
	await fake.fire("tool_execution_start", { toolCallId: "c", toolName: "bash" });
	await waitFor(async () => (await get(d.base, "/api/tasks/pi-stale")).json?.tool?.name === "bash", {
		label: "tool up",
	});

	await post(d.base, "/api/tasks/pi-stale/abort", {});
	// 命令被取走，abort 抛错被吞；插件仍然活着
	await waitFor(async () => {
		const r = await get(d.base, `/api/commands?name=pi-stale`);
		return r.json.commands.length === 0;
	}, { label: "command drained" });
	assert.equal(fake.aborts.length, 0, "stale ctx 不该真的 abort 成功");
});

test("idle 时收到 abort：不调 abort", async () => {
	const d = await bootDaemon({ tickMs: 20 });
	cleanups.push(d.close);

	process.env.SUPERVISOR_URL = d.base;
	process.env.SUPERVISOR_NAME = "pi-idle";
	process.env.SUPERVISOR_POLL_MS = "20";

	const plugin = await load();
	const fake = makeFakePi({ idle: true });
	plugin(fake.pi);

	await fake.fire("session_start");
	await fake.fire("tool_execution_start", { toolCallId: "c", toolName: "bash" });
	await waitFor(async () => (await get(d.base, "/api/tasks/pi-idle")).json?.tool?.name === "bash", {
		label: "tool up",
	});

	await post(d.base, "/api/tasks/pi-idle/abort", {});
	await waitFor(async () => (await get(d.base, `/api/commands?name=pi-idle`)).json.commands.length === 0, {
		label: "drained",
	});
	assert.equal(fake.aborts.length, 0);
});

test("事件洪峰：100 次 tool 起停不崩、台账最终一致", async () => {
	const d = await bootDaemon({ tickMs: 20 });
	cleanups.push(d.close);

	process.env.SUPERVISOR_URL = d.base;
	process.env.SUPERVISOR_NAME = "pi-flood";
	process.env.SUPERVISOR_POLL_MS = "50";

	const plugin = await load();
	const fake = makeFakePi();
	plugin(fake.pi);

	await fake.fire("session_start");
	for (let i = 0; i < 100; i++) {
		await fake.fire("tool_execution_start", { toolCallId: `c${i}`, toolName: "bash" });
		await fake.fire("tool_execution_end", { toolCallId: `c${i}` });
	}
	const { json } = await get(d.base, "/api/tasks/pi-flood");
	assert.equal(json.tool, null);
	assert.equal(json.state, "running");
});
