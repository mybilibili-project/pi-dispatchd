// store-sandbox.test.js —— 台账在沙箱里的持久化/损坏/原子性。
// 对应 agentlink 的 store-sandbox.test.js：每个用例一个临时目录，互不污染。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Store } from "../src/store.js";
import { makeTempDir } from "./helpers/tmp.js";

describe("台账沙箱", () => {
	test("落盘后新实例能读回", () => {
		const dir = makeTempDir("dispatchd-store-");
		const a = new Store(dir);
		a.upsert("pi-a", { cwd: "/work/a", state: "running" });
		const b = new Store(dir);
		assert.equal(b.get("pi-a").cwd, "/work/a");
	});

	test("原子写：save 后不残留 .tmp", () => {
		const dir = makeTempDir("dispatchd-store-");
		const s = new Store(dir);
		s.upsert("pi-a", { cwd: "/x" });
		assert.ok(fs.existsSync(s.file));
		assert.ok(!fs.existsSync(s.file + ".tmp"), "tmp 文件应已被 rename 掉");
	});

	test("文件损坏 → 空台账，不崩", () => {
		const dir = makeTempDir("dispatchd-store-");
		fs.writeFileSync(path.join(dir, "tasks.json"), "{ not json");
		const s = new Store(dir);
		assert.deepEqual(s.list(), []);
		// 还能继续写
		s.upsert("pi-a", { state: "running" });
		assert.equal(new Store(dir).get("pi-a").state, "running");
	});

	test("upsert 合并字段，不覆盖已有", () => {
		const dir = makeTempDir("dispatchd-store-");
		const s = new Store(dir);
		s.upsert("pi-a", { cwd: "/a", agent: "pi" });
		s.upsert("pi-a", { state: "blocked" });
		const t = s.get("pi-a");
		assert.equal(t.cwd, "/a");
		assert.equal(t.agent, "pi");
		assert.equal(t.state, "blocked");
	});

	test("setState 记账 attempts，并 emit 事件", () => {
		const dir = makeTempDir("dispatchd-store-");
		const s = new Store(dir);
		s.upsert("pi-a", { state: "running" });
		const seen = [];
		s.on("task", (t) => seen.push(t.state));
		s.setState("pi-a", "blocked", { kind: "hung", question: "q", since: 1 });
		assert.equal(seen.at(-1), "blocked");
		assert.equal(s.get("pi-a").attempts, 1);
		s.setState("pi-a", "blocked", { kind: "stuck", question: "q", since: 2 });
		assert.equal(s.get("pi-a").attempts, 2);
	});

	test("list 按 updatedAt 倒序", async () => {
		const dir = makeTempDir("dispatchd-store-");
		const s = new Store(dir);
		s.upsert("old", {});
		await new Promise((r) => setTimeout(r, 5));
		s.upsert("new", {});
		assert.deepEqual(s.list().map((t) => t.name), ["new", "old"]);
	});
});
