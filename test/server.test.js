import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { createServer } from "../src/server.js";

async function start() {
	const store = new Store();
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

// ---- 场景接线：report 会武装截止时间 / 立刻判事件场景 ----
import { bootDaemon, post as hpost, get as hget } from "./helpers/server.js";

test("tool_start 武装截止时间，tool_end 取消", async () => {
	const d = await bootDaemon({ hungMs: 5000 });
	try {
		await hpost(d.base, "/api/report", { name: "pi-a", event: "tool_start", toolName: "bash", toolCallId: "c1" });
		assert.equal(d.deadlines.size(), 1, "工具开始 → 挂一个截止时间");
		await hpost(d.base, "/api/report", { name: "pi-a", event: "tool_end", toolName: "bash", toolCallId: "c1" });
		assert.equal(d.deadlines.size(), 0, "工具结束 → 取消");
	} finally {
		await d.close();
	}
});

test("round 上报立刻触发事件场景，不用等任何定时器", async () => {
	const d = await bootDaemon();
	try {
		await hpost(d.base, "/api/report", { name: "pi-a", event: "register", objective: "统一 seen" });
		await hpost(d.base, "/api/report", { name: "pi-a", event: "round", rounds: 1, text: "改了 3 处" });

		const { json } = await hget(d.base, "/api/anomalies?wait=0&peek=1");
		assert.equal(json.anomalies.length, 1);
		assert.equal(json.anomalies[0].kind, "round-review");
		assert.equal(json.anomalies[0].scenario, "round-review");
	} finally {
		await d.close();
	}
});

test("continue 端点：入队一条带指令的命令，并记结论", async () => {
	const d = await bootDaemon();
	try {
		await hpost(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
		const r = await hpost(d.base, "/api/tasks/pi-a/continue", { text: "下一步：跑 npm test" });
		assert.equal(r.status, 200);
		assert.equal(r.json.decision, "continue");

		const cmd = await hget(d.base, "/api/commands?name=pi-a");
		assert.deepEqual(
			cmd.json.commands.map((c) => [c.action, c.text]),
			[["continue", "下一步：跑 npm test"]],
		);

		const t = await hget(d.base, "/api/tasks/pi-a");
		assert.equal(t.json.judged.decision, "continue");
		assert.equal(t.json.judged.reason, "下一步：跑 npm test");
	} finally {
		await d.close();
	}
});

test("continue 不带指令 → 默认“继续。”", async () => {
	const d = await bootDaemon();
	try {
		await hpost(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
		await hpost(d.base, "/api/tasks/pi-a/continue", {});
		const cmd = await hget(d.base, "/api/commands?name=pi-a");
		assert.equal(cmd.json.commands[0].text, "继续。");
	} finally {
		await d.close();
	}
});

test("done 端点：记结论 + 把状态打回 idle", async () => {
	const d = await bootDaemon();
	try {
		await hpost(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
		await hpost(d.base, "/api/report", { name: "pi-a", event: "round", rounds: 1, text: "做完了" });

		const r = await hpost(d.base, "/api/tasks/pi-a/done", { reason: "测试通过" });
		assert.equal(r.status, 200);
		assert.equal(r.json.decision, "done");

		const t = await hget(d.base, "/api/tasks/pi-a");
		assert.equal(t.json.judged.decision, "done");
		assert.equal(t.json.state, "idle", "done 之后不再挂着 blocked");

		const cmd = await hget(d.base, "/api/commands?name=pi-a");
		assert.equal(cmd.json.commands[0].action, "done", "插件要知道该解除监管");
	} finally {
		await d.close();
	}
});

test("continue / done 未知会话 → 404", async () => {
	const d = await bootDaemon();
	try {
		assert.equal((await hpost(d.base, "/api/tasks/nobody/continue", { text: "x" })).status, 404);
		assert.equal((await hpost(d.base, "/api/tasks/nobody/done", {})).status, 404);
	} finally {
		await d.close();
	}
});
