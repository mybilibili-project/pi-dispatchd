// router.test.js —— 只有一种问题：工具卡住（tool-stuck）。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { createRouter, classify } from "../src/router.js";
import { PROBLEMS, isProblem } from "../src/problems.js";
import { makeTempDir } from "./helpers/tmp.js";

const boot = () => {
	const store = new Store(makeTempDir("dispatchd-router-"));
	const router = createRouter(store, { hungMs: 1000, log: () => {} });
	return { store, router };
};

describe("问题清单", () => {
	test("目前只有一种问题", () => {
		assert.deepEqual(Object.keys(PROBLEMS), ["tool-stuck"]);
		assert.ok(isProblem("tool-stuck"));
		assert.ok(!isProblem("stuck"));
	});
});

describe("工具卡住", () => {
	test("超过阈值 → tool-stuck，带证据", () => {
		const t = { state: "running", tool: { name: "bash", startedAt: 0 } };
		const v = classify(t, 200_000, { hungMs: 120_000 });
		assert.equal(v.kind, "tool-stuck");
		assert.match(v.detail, /bash/);
	});

	test("未超阈值 → null", () => {
		const t = { state: "running", tool: { name: "bash", startedAt: 0 } };
		assert.equal(classify(t, 60_000, { hungMs: 120_000 }), null);
	});

	test("没有工具在飞 → null（整轮没动静不算问题）", () => {
		const t = { state: "running", tool: null };
		assert.equal(classify(t, 9e9, { hungMs: 120_000 }), null);
	});

	test("router 写台账并发异常", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1000);
		const actions = router.tick(5000);

		assert.equal(actions.length, 1);
		assert.equal(actions[0].kind, "tool-stuck");
		assert.ok(actions[0].seq > 0);
		assert.equal(store.get("pi-a").state, "blocked");
		assert.equal(store.get("pi-a").attempts, 1);
	});

	test("同一类问题重复 tick 不虚增", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1000);
		assert.equal(router.tick(5000).length, 1);
		assert.equal(router.tick(6000).length, 0);
		assert.equal(router.tick(7000).length, 0);
		assert.equal(store.get("pi-a").attempts, 1);
	});
});
