// router.test.js —— 场景表驱动：tool-stuck（截止时间）+ round-review（事件）。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { createRouter } from "../src/router.js";
import { SCENARIOS, byId } from "../src/scenarios/index.js";

const boot = () => {
	const store = new Store();
	const router = createRouter(store, { log: () => {} });
	return { store, router };
};

describe("场景注册表", () => {
	test("目前注册了两种场景", () => {
		assert.deepEqual(
			SCENARIOS.map((s) => s.id),
			["tool-stuck", "round-review"],
		);
		assert.equal(byId("tool-stuck").trigger, "deadline");
		assert.equal(byId("round-review").trigger, "event");
		assert.equal(byId("round-review").on, "round");
	});

	test("每个场景都声明了 decisions，且都有 abort", () => {
		for (const s of SCENARIOS) {
			assert.ok(Array.isArray(s.decisions) && s.decisions.length > 0, s.id);
			assert.ok(s.decisions.includes("abort"), s.id);
		}
	});
});

describe("场景 tool-stuck（截止时间触发）", () => {
	test("到点记一次，写台账并发异常", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash", toolCallId: "c1" }, 1000);

		const anomaly = router.onDeadline("pi-a");
		assert.equal(anomaly.kind, "tool-stuck");
		assert.match(anomaly.detail, /bash/);
		assert.ok(anomaly.seq > 0);
		assert.equal(store.get("pi-a").state, "blocked");
		assert.equal(store.get("pi-a").blocks.length, 1);
	});

	test("同一个工具只记一次", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash", toolCallId: "c1" }, 1000);
		assert.ok(router.onDeadline("pi-a"));
		assert.equal(router.onDeadline("pi-a"), null, "同一个 toolCallId 不重复记");
		assert.equal(store.get("pi-a").blocks.length, 1);
	});

	test("没有工具在飞 → 不记", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "turn_start" }, 1000);
		assert.equal(router.onDeadline("pi-a"), null);
	});
});

describe("场景 round-review（回合结束触发）", () => {
	test("有目标才触发，材料带最后一条消息", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "把 seen 统一" }, 0);
		ingest(store, { name: "pi-a", event: "round", rounds: 1, text: "改完了 3 处" }, 1);

		const actions = router.onEvent(store.get("pi-a"), "round");
		assert.equal(actions.length, 1);
		assert.equal(actions[0].kind, "round-review");
		assert.equal(store.get("pi-a").lastText, "改完了 3 处");
	});

	test("没有登记目标 → 不触发", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "round", rounds: 1, text: "x" }, 1);
		assert.deepEqual(router.onEvent(store.get("pi-a"), "round"), []);
	});

	test("每一回合各记一次（subject = 回合号）", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "g" }, 0);
		for (const n of [1, 2, 3]) {
			ingest(store, { name: "pi-a", event: "round", rounds: n, text: `第 ${n} 回合` }, n);
			assert.equal(router.onEvent(store.get("pi-a"), "round").length, 1, `回合 ${n}`);
		}
		assert.equal(store.get("pi-a").blocks.length, 3);
	});

	test("register / release 改目标", () => {
		const { store } = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "g" }, 0);
		assert.equal(store.get("pi-a").objective, "g");
		ingest(store, { name: "pi-a", event: "release" }, 1);
		assert.equal(store.get("pi-a").objective, null);
	});
});

describe("去重键的生命周期", () => {
	test("同一 toolCallId 重复触发只记一次；工具结束后同类卡住能重新报", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash", toolCallId: "c1" }, 0);
		assert.ok(router.onDeadline("pi-a"));
		assert.equal(router.onDeadline("pi-a"), null, "同一个工具不重复记");

		ingest(store, { name: "pi-a", event: "tool_end", toolCallId: "c1" }, 100);
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash", toolCallId: "c1" }, 200);
		assert.ok(router.onDeadline("pi-a"), "工具已经回来过，再卡住要能重新报");
		assert.equal(store.get("pi-a").blocks.length, 2);
	});

	test("register 新目标后，第 1 回合能重新报", () => {
		const { store, router } = boot();
		ingest(store, { name: "pi-a", event: "register", objective: "目标一" }, 0);
		ingest(store, { name: "pi-a", event: "round", rounds: 1, text: "x" }, 1);
		assert.equal(router.onEvent(store.get("pi-a"), "round").length, 1);

		ingest(store, { name: "pi-a", event: "register", objective: "目标二" }, 2);
		ingest(store, { name: "pi-a", event: "round", rounds: 1, text: "y" }, 3);
		assert.equal(router.onEvent(store.get("pi-a"), "round").length, 1, "新目标的第 1 回合不能被旧键吞掉");
	});
});
