// plugin-pi.test.js —— pi 扩展的沙箱测试。
// 零真 pi、零真 token、零会话文件：假 ExtensionAPI + 真 HTTP 调度台 + 临时目录。
// 结构照搬 agentlink 的 plugin-agents.test.js（假 pi 记录调用、动态端口、waitFor）。
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { bootDaemon, get, post, waitFor, sleep } from "./helpers/server.js";
import { makeFakePi } from "./helpers/fake-pi.js";

let n = 0;
const load = async () => (await import(`../plugins/pi/pi-supervisor/index.ts?case=${++n}`)).default;

describe("pi 扩展 → 调度台", () => {
	let d;
	before(async () => {
		d = await bootDaemon();
	});
	after(async () => {
		await d.close();
	});

	test("session_start 把 running 写进台账", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-s1";
		process.env.SUPERVISOR_POLL_MS = "30";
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
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-s2";
		process.env.SUPERVISOR_POLL_MS = "30";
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

	test("settled → idle（不判完成也不判偷懒）", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-s3";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.fire("message_end", { message: { role: "assistant", content: "我干完了" } });
		await fake.fire("agent_settled", {});

		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-s3")).json?.state === "idle",
			{ label: "idle" },
		);
		const { json } = await get(d.base, "/api/tasks/pi-s3");
		assert.equal(json.blocker, null);
	});

	test("ui_prompt_start → human 阻塞，end 后恢复 running", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-s5";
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

	test("没有 SUPERVISOR_NAME 时完全不上报", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await sleep(150);
		const { json } = await get(d.base, "/api/tasks");
		assert.ok(!json.tasks.some((t) => t.name === ""), "不该出现空名字任务");
	});
});

describe("把目标交给监工（/supervise）", () => {
	let d;
	before(async () => {
		d = await bootDaemon();
	});
	after(async () => {
		await d.close();
	});

	test("登记目标 → 回合结束上报 → 监工 continue 注入一句指令", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-g1";
		process.env.SUPERVISOR_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.commands.get("supervise").handler("把 operators.ts 的 seen 统一", fake.ctx);

		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-g1")).json?.objective === "把 operators.ts 的 seen 统一",
			{ label: "objective registered" },
		);

		// 回合真正结束：模型停了，控制权交还
		await fake.fire("message_end", { message: { role: "assistant", content: [{ type: "text", text: "改完了 3 处 seen" }] } });
		await fake.fire("agent_settled");

		const anomaly = await waitFor(
			async () => {
				const r = await get(d.base, "/api/anomalies?wait=0&peek=1");
				return (r.json.anomalies || []).find((a) => a.kind === "round-review") || null;
			},
			{ label: "round-review anomaly" },
		);
		assert.match(anomaly.detail, /第 1 回合/);

		// 监工：继续，并给一句具体指令（不是重发目标全文）
		await post(d.base, "/api/tasks/pi-g1/continue", { text: "下一步把剩下 2 处也统一" });
		await waitFor(async () => fake.sent.length > 0, { label: "continue delivered" });
		assert.equal(fake.sent[0].msg.content, "下一步把剩下 2 处也统一");
		assert.equal(fake.sent[0].opts.triggerTurn, true);
	});

	test("/supervise off 解除监管：之后不再上报回合", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-g2";
		process.env.SUPERVISOR_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.commands.get("supervise").handler("目标 A", fake.ctx);
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-g2")).json?.objective === "目标 A",
			{ label: "registered" },
		);

		await fake.commands.get("supervise").handler("off", fake.ctx);
		await waitFor(async () => (await get(d.base, "/api/tasks/pi-g2")).json?.objective === null, {
			label: "released",
		});

		await fake.fire("agent_settled");
		await sleep(120);
		const r = await get(d.base, "/api/anomalies?wait=0&peek=1");
		assert.equal((r.json.anomalies || []).filter((a) => a.name === "pi-g2").length, 0, "解除后不再产生回合异常");
	});
});

describe("目标不注入上下文（核心不变量）", () => {
	let d;
	before(async () => {
		d = await bootDaemon();
	});
	after(async () => {
		await d.close();
	});

	test("/supervise 只登记，不往会话里塞任何东西", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-n1";
		process.env.SUPERVISOR_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.commands.get("supervise").handler("一个很长的终极目标……", fake.ctx);
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-n1")).json?.objective === "一个很长的终极目标……",
			{ label: "registered" },
		);

		assert.equal(fake.sent.length, 0, "登记目标不该往会话里塞消息（目标只在监工台账里）");
	});

	test("continue 不带文本 → 默认“继续。”", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-n2";
		process.env.SUPERVISOR_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.commands.get("supervise").handler("g", fake.ctx);
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-n2")).json?.objective === "g",
			{ label: "registered" },
		);

		await post(d.base, "/api/tasks/pi-n2/continue", { text: "" });
		await waitFor(async () => fake.sent.length > 0, { label: "continue delivered" });
		assert.equal(fake.sent[0].msg.content, "继续。");
	});

	test("监工 done 之后，回合结束不再上报", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-n3";
		process.env.SUPERVISOR_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.commands.get("supervise").handler("g", fake.ctx);
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-n3")).json?.objective === "g",
			{ label: "registered" },
		);

		await post(d.base, "/api/tasks/pi-n3/done", {});
		// 不能去 GET /api/commands 探——那是 claim-on-return，会把命令抢走。
		// 直接等插件的轮询周期（POLL_MS=30）把它取走。
		await sleep(200);

		await fake.fire("agent_settled");
		await sleep(120);
		const r = await get(d.base, "/api/anomalies?wait=0&peek=1");
		const mine = (r.json.anomalies || []).filter((a) => a.name === "pi-n3");
		assert.equal(mine.length, 0, `done 之后解除监管，不再产生回合异常：${JSON.stringify(mine)}`);
	});
});

describe("插件生命周期", () => {
	let d;
	before(async () => {
		d = await bootDaemon();
	});
	after(async () => {
		await d.close();
	});

	test("session_shutdown 停掉命令轮询（abort 不再被取走）", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-l1";
		process.env.SUPERVISOR_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.fire("tool_execution_start", { toolCallId: "c1", toolName: "bash" });
		await waitFor(
			async () => (await get(d.base, "/api/tasks/pi-l1")).json?.tool?.name === "bash",
			{ label: "tool up" },
		);

		await fake.fire("session_shutdown");
		await post(d.base, "/api/tasks/pi-l1/abort", {});
		await sleep(150);

		const r = await get(d.base, "/api/commands?name=pi-l1");
		assert.equal(r.json.commands.length, 1, "轮询已停，命令还在队列里");
		assert.equal(fake.aborts.length, 0, "不该再调 abort");

		const t = await get(d.base, "/api/tasks/pi-l1");
		assert.equal(t.json.state, "exited", "会话退出要告诉调度台，否则台账里全是死会话");
		assert.equal(t.json.tool, null);
	});

	test("message_end 只记 assistant 文本（user 不覆盖）", async () => {
		process.env.SUPERVISOR_URL = d.base;
		process.env.SUPERVISOR_NAME = "pi-l2";
		process.env.SUPERVISOR_POLL_MS = "30";
		const plugin = await load();
		const fake = makeFakePi();
		plugin(fake.pi);

		await fake.fire("session_start");
		await fake.fire("message_end", { message: { role: "assistant", content: [{ type: "text", text: "assistant 说的" }] } });
		await fake.fire("message_end", { message: { role: "user", content: "用户说的" } });
		await fake.fire("agent_settled");

		const t = await waitFor(async () => {
			const r = await get(d.base, "/api/tasks/pi-l2");
			return r.json?.result ? r.json : null;
		}, { label: "settled recorded" });
		assert.equal(t.result, "assistant 说的");
	});
});
