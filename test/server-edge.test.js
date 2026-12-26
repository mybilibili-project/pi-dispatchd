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
