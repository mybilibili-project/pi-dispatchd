// supervisor.test.js —— 调度台只记账；杀不杀由监工用 CLI 决定。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { createRouter } from "../src/router.js";
import { buildReview } from "../src/supervisor.js";
import { makeTempDir } from "./helpers/tmp.js";
import { bootDaemon, post, get } from "./helpers/server.js";

const boot = () => {
	const store = new Store(makeTempDir("dispatchd-pass-"));
	const router = createRouter(store, { hungMs: 1000, log: () => {} });
	return { store, router };
};

describe("调度台只记账，不处置", () => {
	test("工具卡住只标记 blocked，不 abort、不下发命令", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(5000);

		const t = store.get("pi-a");
		assert.equal(t.state, "blocked");
		assert.equal(t.blocker.kind, "tool-stuck");
		assert.equal(t.blocks.length, 1);
		assert.equal(t.abortedAt, undefined, "调度台绝不自己 abort");
	});

	test("反复卡住只累加历史，仍然不自动处置", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(5000);
		ingest(store, { name: "pi-a", event: "tool_end" }, 6000);
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 7000);
		router.tick(9000);

		const t = store.get("pi-a");
		assert.equal(t.blocks.length, 2);
		assert.equal(t.abortedAt, undefined, "第二次也不自动杀");
	});

	test("工具结束 → 从 blocked 回到 running", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(5000);
		assert.equal(store.get("pi-a").state, "blocked");

		ingest(store, { name: "pi-a", event: "tool_end" }, 6000);
		assert.equal(store.get("pi-a").state, "running");
		assert.equal(store.get("pi-a").blocker, null);
	});
});

describe("监工材料（review）", () => {
	test("含会话文件、历史次数、三条命令", () => {
		const store = new Store(makeTempDir("dispatchd-pass-"));
		ingest(
			store,
			{ name: "pi-a", event: "tool_start", toolName: "bash", sessionFile: "/s/a.jsonl", cwd: "/work" },
			0,
		);
		store.setState("pi-a", "blocked", { kind: "tool-stuck", detail: "工具 bash 已运行 130s 无返回", since: 0 });
		store.addBlock("pi-a", { at: 1, kind: "tool-stuck", tool: "bash" });

		const text = buildReview(store.get("pi-a"), { now: 130_000 });
		assert.match(text, /\/s\/a\.jsonl/);
		assert.match(text, /历史阻塞: 1 次/);
		assert.match(text, /pi-dispatchd abort pi-a/);
		assert.match(text, /pi-dispatchd keep pi-a/);
		assert.match(text, /pi-dispatchd notify pi-a/);
	});
});

describe("监工下令（HTTP）", () => {
	test("abort → 命令入队，扩展会取走", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/tasks/pi-a/abort", {});
			assert.equal(r.json.queued, 1);

			const { json } = await get(d.base, "/api/commands?name=pi-a");
			assert.equal(json.commands[0].action, "abort");
		} finally {
			await d.close();
		}
	});

	test("keep → 记结论，不产生 abort 命令", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/tasks/pi-a/judge", { decision: "keep", reason: "构建慢" });
			assert.equal(r.status, 200);
			assert.equal((await get(d.base, "/api/tasks/pi-a")).json.judged.decision, "keep");

			const { json } = await get(d.base, "/api/commands?name=pi-a");
			assert.deepEqual(json.commands, []);
		} finally {
			await d.close();
		}
	});

	test("notify → 记结论", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/tasks/pi-a/judge", { decision: "notify", reason: "像在等人" });
			assert.equal(r.status, 200);
			assert.equal((await get(d.base, "/api/tasks/pi-a")).json.judged.decision, "notify");
		} finally {
			await d.close();
		}
	});

	test("judge 传 abort → 400（abort 有专用端点）", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/tasks/pi-a/judge", { decision: "abort" });
			assert.equal(r.status, 400);
		} finally {
			await d.close();
		}
	});

	test("未知会话 → 404", async () => {
		const d = await bootDaemon();
		try {
			assert.equal((await post(d.base, "/api/tasks/nobody/abort", {})).status, 404);
			assert.equal((await post(d.base, "/api/tasks/nobody/judge", { decision: "keep" })).status, 404);
		} finally {
			await d.close();
		}
	});
});
