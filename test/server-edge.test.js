// server-edge.test.js —— 边界：未知路由、超大 body、未知场景的材料兜底。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { buildReview } from "../src/supervisor.js";
import { bootDaemon, get, post } from "./helpers/server.js";

describe("HTTP 边界", () => {
	test("未知路由 → 404", async () => {
		const d = await bootDaemon();
		try {
			const r = await get(d.base, "/api/nope");
			assert.equal(r.status, 404);
			assert.equal(r.json.ok, false);
		} finally {
			await d.close();
		}
	});

	test("超大 body → 400，不崩", async () => {
		const d = await bootDaemon();
		try {
			const r = await post(d.base, "/api/report", { name: "pi-a", event: "settled", text: "x".repeat(1_100_000) });
			assert.equal(r.status, 413);
			// 调度台还活着
			const h = await get(d.base, "/healthz");
			assert.equal(h.status, 200);
		} finally {
			await d.close();
		}
	});

	test("healthz 报告台账里的会话数", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "settled" });
			await post(d.base, "/api/report", { name: "pi-b", event: "settled" });
			const r = await get(d.base, "/healthz");
			assert.equal(r.json.tasks, 2);
		} finally {
			await d.close();
		}
	});
});

describe("review 兜底", () => {
	test("未知场景 kind：仍然给出默认的两条命令，不崩", () => {
		const store = new Store();
		store.upsert("pi-a", { state: "blocked" });
		store.setState("pi-a", "blocked", { kind: "some-future-scenario", detail: "未来场景", since: 0 });
		const text = buildReview(store.get("pi-a"));
		assert.match(text, /some-future-scenario/);
		assert.match(text, /pi-supervisor abort pi-a/);
		assert.match(text, /pi-supervisor keep pi-a/);
		assert.doesNotMatch(text, /continue/, "未知场景不给 continue");
	});

	test("没有 blocker 的会话也能出材料", () => {
		const store = new Store();
		store.upsert("pi-a", { state: "running", cwd: "/w" });
		const text = buildReview(store.get("pi-a"));
		assert.match(text, /状态: running/);
		assert.match(text, /场景: -/);
	});
});

describe("会话退出", () => {
	test("bye 会取消该会话的截止时间（不会对着已退出的会话报卡死）", async () => {
		const d = await bootDaemon({ hungMs: 5000 });
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "tool_start", toolName: "bash", toolCallId: "c1" });
			assert.equal(d.deadlines.size(), 1);
			await post(d.base, "/api/report", { name: "pi-a", event: "bye" });
			assert.equal(d.deadlines.size(), 0);
			assert.equal((await get(d.base, "/api/tasks/pi-a")).json.state, "exited");
		} finally {
			await d.close();
		}
	});
});

describe("问题队列上限", () => {
	test("超过 500 条时丢掉最老的，不无限涨", async () => {
		const d = await bootDaemon();
		try {
			// 直接喂 router，不走 HTTP（500 多次请求太慢）
			d.store.upsert("pi-a", { objective: "g" });
			for (let i = 1; i <= 505; i++) {
				d.store.upsert("pi-a", { rounds: i });
				d.router.onEvent(d.store.get("pi-a"), "round");
			}
			const r = await get(d.base, "/api/anomalies?wait=0&peek=1");
			assert.equal(r.json.anomalies.length, 500, "队列上限 500");
			assert.equal(r.json.anomalies.at(-1).seq, 505, "保留最新的");
			assert.equal(r.json.anomalies[0].seq, 6, "丢掉最老的 5 条");
		} finally {
			await d.close();
		}
	});
});
