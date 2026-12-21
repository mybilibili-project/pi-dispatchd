// router-nudge.test.js —— semantic 阻塞超时后自动 nudge 一次，不重复。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { createRouter, NUDGE_BODY } from "../src/router.js";
import { makeTempDir } from "./helpers/tmp.js";

describe("自动 nudge", () => {
	test("semantic 阻塞未超阈值不 nudge", () => {
		const store = new Store(makeTempDir("dispatchd-nudge-"));
		ingest(store, { name: "pi-a", event: "settled", text: "我干完了" }, 0);
		const actions = [];
		const router = createRouter(store, {
			nudgeMs: 1000,
			hungMs: 1e9,
			staleMs: 1e9,
			log: () => {},
			onAction: (a) => actions.push(a),
		});
		router.tick(500);
		assert.equal(actions.length, 0);
	});

	test("semantic 阻塞超阈值 → nudge 一次，带固定文案", () => {
		const store = new Store(makeTempDir("dispatchd-nudge-"));
		ingest(store, { name: "pi-a", event: "settled", text: "我干完了" }, 0);
		const actions = [];
		const router = createRouter(store, {
			nudgeMs: 1000,
			hungMs: 1e9,
			staleMs: 1e9,
			log: () => {},
			onAction: (a) => actions.push(a),
		});
		router.tick(2000);
		assert.equal(actions.length, 1);
		assert.equal(actions[0].action, "nudge");
		assert.equal(actions[0].body, NUDGE_BODY);
		assert.match(actions[0].body, /RESULT: DONE/);
	});

	test("nudge 之后不再重复", () => {
		const store = new Store(makeTempDir("dispatchd-nudge-"));
		ingest(store, { name: "pi-a", event: "settled", text: "我干完了" }, 0);
		const actions = [];
		const router = createRouter(store, {
			nudgeMs: 1000,
			hungMs: 1e9,
			staleMs: 1e9,
			log: () => {},
			onAction: (a) => actions.push(a),
		});
		router.tick(2000);
		router.tick(5000);
		router.tick(9000);
		assert.equal(actions.length, 1, "只 nudge 一次");
		assert.ok(store.get("pi-a").nudgedAt, "nudgedAt 落账");
	});

	test("hung 不触发 nudge（那是 abort 的事）", () => {
		const store = new Store(makeTempDir("dispatchd-nudge-"));
		ingest(store, { name: "pi-b", event: "tool_start", toolName: "bash" }, 0);
		const actions = [];
		const router = createRouter(store, {
			hungMs: 1000,
			staleMs: 1e9,
			nudgeMs: 100,
			log: () => {},
			onAction: (a) => actions.push(a),
		});
		router.tick(5000);
		router.tick(9000);
		assert.ok(actions.every((a) => a.action !== "nudge"));
	});
});
