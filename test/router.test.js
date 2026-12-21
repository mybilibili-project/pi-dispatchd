import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { classify, createRouter } from "../src/router.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "dispatchd-"));

test("工具在飞超过阈值 → hung", () => {
	const task = { state: "running", tool: { name: "bash", startedAt: 0 }, updatedAt: 0 };
	const v = classify(task, 200_000, { hungMs: 120_000, staleMs: 600_000 });
	assert.equal(v.kind, "hung");
	assert.match(v.question, /bash/);
});

test("工具在飞未超阈值 → 不改", () => {
	const task = { state: "running", tool: { name: "bash", startedAt: 0 }, updatedAt: 0 };
	assert.equal(classify(task, 60_000, { hungMs: 120_000, staleMs: 600_000 }), null);
});

test("长时间无事件 → stuck", () => {
	const task = { state: "running", tool: null, updatedAt: 0 };
	const v = classify(task, 700_000, { hungMs: 120_000, staleMs: 600_000 });
	assert.equal(v.kind, "stuck");
});

test("已完成的任务不再判定", () => {
	assert.equal(classify({ state: "done", tool: null, updatedAt: 0 }, 9e12, {}), null);
});

test("router 会把 hung 写进台账并返回动作", () => {
	const store = new Store(tmp());
	ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1000);
	const router = createRouter(store, { hungMs: 1000, staleMs: 600_000, autoAbort: false, log: () => {} });
	const actions = router.tick(5000);
	assert.equal(actions.length, 1);
	assert.equal(actions[0].kind, "hung");
	assert.equal(store.get("pi-a").state, "blocked");
	assert.equal(store.get("pi-a").attempts, 1);
});

test("同一类阻塞重复 tick 不虚增 attempts", () => {
	const store = new Store(tmp());
	ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1000);
	const router = createRouter(store, { hungMs: 1000, staleMs: 600_000, autoAbort: false, log: () => {} });
	assert.equal(router.tick(5000).length, 1);
	assert.equal(router.tick(6000).length, 0);
	assert.equal(router.tick(7000).length, 0);
	assert.equal(store.get("pi-a").attempts, 1);
});
