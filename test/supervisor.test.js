// supervisor.test.js —— 三段式：检测 → 问监工 → 累计升级。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { createRouter } from "../src/router.js";
import { buildReviewRequest, shouldAskSupervisor } from "../src/supervisor.js";
import { makeTempDir } from "./helpers/tmp.js";
import { bootDaemon, post, get } from "./helpers/server.js";

function boot(opts = {}) {
	const store = new Store(makeTempDir("dispatchd-sup-"));
	const actions = [];
	const router = createRouter(store, {
		hungMs: 1000,
		staleMs: 1e9,
		nudgeMs: 1e9,
		escalateAfter: 2,
		log: () => {},
		onAction: (a) => actions.push(a),
		...opts,
	});
	return { store, router, actions };
}

describe("监工协议", () => {
	test("配了监工：首次 hung 只发 review，不杀", () => {
		const { store, router, actions } = boot({ supervisor: "pi-overseer" });
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(2000);

		const review = actions.find((a) => a.action === "review");
		assert.ok(review, "应该发 review");
		assert.equal(review.supervisor, "pi-overseer");
		assert.match(review.body, /审查请求/);
		assert.match(review.body, /pi-a/);
		assert.ok(actions.every((a) => a.action !== "abort"), "还没判，不该杀");
		assert.ok(store.get("pi-a").judgingAt);
	});

	test("监工说 keep：放过，不杀", () => {
		const { store, router, actions } = boot({ supervisor: "pi-overseer" });
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(2000);
		store.setJudged("pi-a", { decision: "keep", reason: "构建慢，正常" });

		router.tick(3000);
		assert.ok(actions.every((a) => a.action !== "abort"));
	});

	test("监工说 abort：下发 abort", () => {
		const { store, router, actions } = boot({ supervisor: "pi-overseer" });
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(2000);
		store.setJudged("pi-a", { decision: "abort", reason: "确实卡死" });

		router.tick(3000);
		assert.ok(actions.some((a) => a.action === "abort"));
	});

	test("监工不回：一直等，绝不杀", () => {
		const { store, router, actions } = boot({ supervisor: "pi-overseer" });
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(2000);
		router.tick(5_000);
		router.tick(60_000);
		router.tick(600_000);
		assert.ok(actions.every((a) => a.action !== "abort"), "监工没回就绝不杀");
		assert.ok(store.get("pi-a").judgingAt, "仍在等");
		assert.equal(store.get("pi-a").judged, null);
	});

	test("累计怀疑：第一次放过，第二次直接杀", () => {
		const { store, router, actions } = boot({ supervisor: "pi-overseer", escalateAfter: 2 });
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(2000);
		store.setJudged("pi-a", { decision: "keep", reason: "第一次，正常" });

		// 工具结束，再来一次
		ingest(store, { name: "pi-a", event: "tool_end" }, 3000);
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 4000);
		router.tick(6000);

		assert.equal(store.get("pi-a").blocks.length, 2, "应该有两次阻塞记录");
		assert.ok(actions.some((a) => a.action === "abort"), "第二次不再问，直接杀");
	});

	test("没配监工：行为回退到直接 abort", () => {
		const { store, router, actions } = boot({ supervisor: "" });
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		router.tick(2000);
		assert.ok(actions.some((a) => a.action === "abort"));
		assert.ok(actions.every((a) => a.action !== "review"));
	});

	test("已经问过还没回 → waiting，不是 fresh", () => {
		const ask = shouldAskSupervisor({ name: "pi-a", blocks: [{ at: 1 }], judgingAt: 2 }, { supervisor: "pi-overseer" });
		assert.equal(ask.ask, false);
		assert.equal(ask.reason, "waiting");
	});

	test("监工自己卡住不会被问", () => {
		const ask = shouldAskSupervisor(
			{ name: "pi-overseer", blocks: [{ at: 1 }] },
			{ supervisor: "pi-overseer", escalateAfter: 2 },
		);
		assert.equal(ask.ask, false);
		assert.equal(ask.reason, "self");
	});
});

describe("审查材料", () => {
	test("包含会话文件、历史次数、上次判断", () => {
		const text = buildReviewRequest(
			{
				name: "pi-a",
				sessionFile: "/s/a.jsonl",
				cwd: "/work",
				blocker: { kind: "hung", question: "工具 bash 已运行 120s 无返回", since: 0 },
				blocks: [{ at: 1, kind: "hung" }],
				judged: { decision: "keep", reason: "上次正常" },
			},
			{ escalateAfter: 2, windowMs: 3_600_000, now: 120_000 },
		);
		assert.match(text, /\/s\/a\.jsonl/);
		assert.match(text, /历史阻塞: 1 次/);
		assert.match(text, /上次判断: keep/);
		assert.match(text, /api\/review/);
	});
});

describe("/api/review", () => {
	test("非法 decision → 400", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/review", { name: "pi-a", decision: "kill" });
			assert.equal(r.status, 400);
		} finally {
			await d.close();
		}
	});

	test("abort → 记结论并下发 abort 命令", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/review", { name: "pi-a", decision: "abort", reason: "卡死" });
			assert.equal(r.status, 200);
			assert.equal((await get(d.base, "/api/tasks/pi-a")).json.judged.decision, "abort");

			const { json } = await get(d.base, "/api/commands?name=pi-a");
			assert.equal(json.commands[0].action, "abort");
		} finally {
			await d.close();
		}
	});

	test("未知会话 → 404", async () => {
		const d = await bootDaemon();
		try {
			const r = await post(d.base, "/api/review", { name: "nobody", decision: "keep" });
			assert.equal(r.status, 404);
		} finally {
			await d.close();
		}
	});
});
