import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";

const boot = () => new Store();

describe("上报 → 台账", () => {
	test("tool_start 记录起始时间，tool_end 清掉", () => {
		const store = boot();
		const a = ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1000);
		assert.equal(a.tool.name, "bash");
		assert.equal(a.tool.startedAt, 1000);

		const b = ingest(store, { name: "pi-a", event: "tool_end" }, 2000);
		assert.equal(b.tool, null);
	});

	test("工具结束时从 blocked 回到 running", () => {
		const store = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		store.setState("pi-a", "blocked", { kind: "tool-stuck", detail: "x", since: 1 });

		ingest(store, { name: "pi-a", event: "tool_end" }, 2000);
		assert.equal(store.get("pi-a").state, "running");
		assert.equal(store.get("pi-a").blocker, null);
	});

	test("ui_prompt_start → human 阻塞，end 后恢复", () => {
		const store = boot();
		const t = ingest(store, { name: "pi-a", event: "ui_prompt_start", title: "要删吗" });
		assert.equal(t.state, "blocked");
		assert.equal(t.blocker.kind, "human");
		assert.equal(t.blocker.question, "要删吗");

		const u = ingest(store, { name: "pi-a", event: "ui_prompt_end" });
		assert.equal(u.state, "running");
	});

	test("settled → idle，不判完成也不判偷懒", () => {
		const store = boot();
		const t = ingest(store, { name: "pi-a", event: "settled", text: "干完了" });
		assert.equal(t.state, "idle");
		assert.equal(t.blocker, null);
		assert.equal(t.result, "干完了");
	});

	test("cwd / agent / sessionId / sessionFile 落到台账", () => {
		const store = boot();
		const t = ingest(store, {
			name: "pi-a",
			event: "turn_start",
			cwd: "/work/x",
			agent: "pi",
			sessionId: "s1",
			sessionFile: "/s/1.jsonl",
		});
		assert.equal(t.cwd, "/work/x");
		assert.equal(t.agent, "pi");
		assert.equal(t.sessionId, "s1");
		assert.equal(t.sessionFile, "/s/1.jsonl");
	});

	test("没有 name 直接报错", () => {
		const store = boot();
		assert.throws(() => ingest(store, { event: "turn_start" }), /name required/);
	});
});

describe("把目标交给监工（台账字段）", () => {
	test("register：目标进台账，回合清零，状态回 idle", () => {
		const store = boot();
		const t = ingest(store, { name: "pi-a", event: "register", objective: "统一 seen" }, 10);
		assert.equal(t.objective, "统一 seen");
		assert.equal(t.rounds, 0);
		assert.equal(t.state, "idle");
	});

	test("round：记回合号 + 最后一条消息，清掉在飞的工具", () => {
		const store = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "g" }, 0);
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1);
		const t = ingest(store, { name: "pi-a", event: "round", rounds: 3, text: "改了 3 处" }, 2);
		assert.equal(t.rounds, 3);
		assert.equal(t.lastText, "改了 3 处");
		assert.equal(t.tool, null, "回合结束，不可能还有工具在飞");
		assert.equal(t.state, "idle");
	});

	test("round 没带 objective 时不冲掉已登记的目标", () => {
		const store = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "原目标" }, 0);
		const t = ingest(store, { name: "pi-a", event: "round", rounds: 1, text: "x" }, 1);
		assert.equal(t.objective, "原目标");
	});

	test("release：目标清空", () => {
		const store = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "g" }, 0);
		const t = ingest(store, { name: "pi-a", event: "release" }, 1);
		assert.equal(t.objective, null);
	});
});

describe("未知事件", () => {
	test("不认识的事件：只合并公共字段，不改状态", () => {
		const store = boot();
		ingest(store, { name: "pi-a", event: "turn_start", cwd: "/w" }, 0);
		const t = ingest(store, { name: "pi-a", event: "future_event", cwd: "/w2" }, 1);
		assert.equal(t.cwd, "/w2", "公共字段照常合并");
		assert.equal(t.state, "running", "状态不被未知事件改动");
	});
});

describe("会话退出", () => {
	test("bye：状态 exited，清掉工具和阻塞，目标置空", () => {
		const store = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "g" }, 0);
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1);
		const t = ingest(store, { name: "pi-a", event: "bye" }, 2);
		assert.equal(t.state, "exited");
		assert.equal(t.tool, null);
		assert.equal(t.blocker, null);
		assert.equal(t.objective, null);
	});
});
