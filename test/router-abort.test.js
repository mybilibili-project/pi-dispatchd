// router-abort.test.js —— hung 自动下发 abort，只下一次。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { createRouter } from "../src/router.js";
import { makeTempDir } from "./helpers/tmp.js";

function boot(opts = {}) {
	const store = new Store(makeTempDir("dispatchd-abort-"));
	ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
	const actions = [];
	const router = createRouter(store, {
		hungMs: 1000,
		staleMs: 1e9,
		nudgeMs: 1e9,
		log: () => {},
		onAction: (a) => actions.push(a),
		...opts,
	});
	return { store, router, actions };
}

describe("hung 自动 abort", () => {
	test("超阈值下发一次 abort", () => {
		const { store, router, actions } = boot();
		router.tick(5000);
		assert.ok(actions.some((a) => a.action === "abort"));
		assert.ok(store.get("pi-a").abortedAt);
	});

	test("不重复下发", () => {
		const { router, actions } = boot();
		router.tick(5000);
		router.tick(9000);
		router.tick(15000);
		assert.equal(actions.filter((a) => a.action === "abort").length, 1);
	});

	test("autoAbort=false 时只标记不杀", () => {
		const { store, router, actions } = boot({ autoAbort: false });
		router.tick(5000);
		assert.ok(actions.every((a) => a.action !== "abort"));
		assert.equal(store.get("pi-a").abortedAt, undefined);
	});

	test("semantic 阻塞不触发 abort", () => {
		const store = new Store(makeTempDir("dispatchd-abort-"));
		ingest(store, { name: "pi-b", event: "settled", text: "我干完了" }, 0);
		const actions = [];
		const router = createRouter(store, {
			hungMs: 1e9,
			staleMs: 1e9,
			nudgeMs: 1e9,
			log: () => {},
			onAction: (a) => actions.push(a),
		});
		router.tick(5000);
		assert.ok(actions.every((a) => a.action !== "abort"));
	});
});
