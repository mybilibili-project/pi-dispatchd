// plugin-pi.test.js —— pi 扩展的沙箱测试。
// 零真 pi、零真 token、零会话文件：假 ExtensionAPI + 真 HTTP 调度台 + 临时目录。
// 结构照搬 agentlink 的 plugin-agents.test.js（假 pi 记录调用、动态端口、waitFor）。
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { bootDaemon, get, post, waitFor, sleep } from "./helpers/server.js";
import { makeFakePi } from "./helpers/fake-pi.js";

let n = 0;
const load = async () => (await import(`../plugins/pi/agent-dispatchd.js?case=${++n}`)).default;

describe("pi 扩展 → 调度台", () => {
	let d;
	before(async () => {
		d = await bootDaemon({ tickMs: 20 });
	});
	after(async () => {
		await d.close();
	});

	test("session_start 把 running 写进台账", async () => {
		process.env.DISPATCHD_URL = d.base;
		process.env.DISPATCHD_NAME = "pi-s1";
		process.env.DISPATCHD_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		const { json } = await waitFor(
			async () => {
				const r = await get(d.base, "/api/tasks/pi-s1");
				return r.status === 200 ? r : null;
			},
			{ label: "task created" },
		);

		assert.equal(json.state, "running");
		assert.equal(json.agent, "pi");
		assert.equal(json.cwd, "/work/x");
		assert.equal(json.sessionId, "sid-test");
	});

	test("tool_start 记工具，abort 命令能到达并调 ctx.abort()", async () => {
		process.env.DISPATCHD_URL = d.base;
		process.env.DISPATCHD_NAME = "pi-s2";
		process.env.DISPATCHD_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.fire("tool_execution_start", { toolCallId: "c1", toolName: "bash" });

		await waitFor(
			async () => {
				const r = await get(d.base, "/api/tasks/pi-s2");
				return r.json?.tool?.name === "bash";
			},
			{ label: "tool recorded" },
		);

		await post(d.base, "/api/tasks/pi-s2/abort", {});
		await waitFor(() => fake.aborts.length > 0, { label: "ctx.abort" });
		assert.equal(fake.aborts.length, 1);

		await fake.fire("tool_execution_end", { toolCallId: "c1", toolName: "bash" });
		await waitFor(
			async () => {
				const r = await get(d.base, "/api/tasks/pi-s2");
				return r.json?.tool === null;
			},
			{ label: "tool cleared" },
		);
	});

	test("人应答 → nudge → pi.sendMessage 带 triggerTurn/followUp", async () => {
		process.env.DISPATCHD_URL = d.base;
		process.env.DISPATCHD_NAME = "pi-n1";
		process.env.DISPATCHD_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-n1")).status === 200,
			{ label: "task up" },
		);

		const r = await post(d.base, "/api/tasks/pi-n1/answer", { body: "用 A 方案，别碰旧接口" });
		assert.equal(r.json.ok, true);

		await waitFor(() => fake.sent.length > 0, { label: "nudge delivered" });
		assert.equal(fake.sent.length, 1);
		assert.equal(fake.sent[0].msg.content, "用 A 方案，别碰旧接口");
		assert.equal(fake.sent[0].msg.customType, "dispatchd");
		assert.deepEqual(fake.sent[0].opts, { triggerTurn: true, deliverAs: "followUp" });
	});

	test("settled + RESULT: DONE → done", async () => {
		process.env.DISPATCHD_URL = d.base;
		process.env.DISPATCHD_NAME = "pi-s3";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.fire("message_end", {
			message: { role: "assistant", content: [{ type: "text", text: "干完了\nRESULT: DONE" }] },
		});
		await fake.fire("agent_settled", {});

		await waitFor(
			async () => {
				const r = await get(d.base, "/api/tasks/pi-s3");
				return r.json?.state === "done";
			},
			{ label: "done" },
		);
	});

	test("settled 没给 RESULT → semantic 阻塞", async () => {
		process.env.DISPATCHD_URL = d.base;
		process.env.DISPATCHD_NAME = "pi-s4";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.fire("message_end", { message: { role: "assistant", content: "我干完了" } });
		await fake.fire("agent_settled", {});

		await waitFor(
			async () => {
				const r = await get(d.base, "/api/tasks/pi-s4");
				return r.json?.state === "blocked";
			},
			{ label: "blocked" },
		);
		const { json } = await get(d.base, "/api/tasks/pi-s4");
		assert.equal(json.blocker.kind, "semantic");
	});

	test("ui_prompt_start → human 阻塞，end 后恢复 running", async () => {
		process.env.DISPATCHD_URL = d.base;
		process.env.DISPATCHD_NAME = "pi-s5";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.fire("ui_prompt_start", { title: "要删吗", kind: "confirm" });
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-s5")).json?.blocker?.kind === "human",
			{ label: "human" },
		);

		await fake.fire("ui_prompt_end", {});
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-s5")).json?.state === "running",
			{ label: "resumed" },
		);
	});

	test("没有 DISPATCHD_NAME 时完全不上报", async () => {
		process.env.DISPATCHD_URL = d.base;
		process.env.DISPATCHD_NAME = "";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await sleep(150);
		const { json } = await get(d.base, "/api/tasks");
		assert.ok(!json.tasks.some((t) => t.name === ""), "不该出现空名字任务");
	});
});
