// store.test.js —— 台账全内存，不落盘。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/store.js";
import { Settings } from "../src/settings.js";

describe("台账：纯内存", () => {
	test("构造后不在磁盘产生任何文件", () => {
		const cwd = process.cwd();
		const before = fs.readdirSync(cwd).length;
		const s = new Store();
		s.upsert("pi-a", { state: "running" });
		s.setState("pi-a", "blocked", { kind: "tool-stuck", detail: "x", since: 1 });
		assert.equal(fs.readdirSync(cwd).length, before, "工作目录不该多出文件");
		assert.equal(s.file, undefined, "没有落盘路径");
	});

	test("upsert 合并字段，不覆盖已有", () => {
		const s = new Store();
		s.upsert("pi-a", { cwd: "/a", agent: "pi" });
		s.upsert("pi-a", { state: "blocked" });
		const t = s.get("pi-a");
		assert.equal(t.cwd, "/a");
		assert.equal(t.agent, "pi");
		assert.equal(t.state, "blocked");
	});

	test("setState 记 attempts 并 emit", () => {
		const s = new Store();
		s.upsert("pi-a", { state: "running" });
		const seen = [];
		s.on("task", (t) => seen.push(t.state));
		s.setState("pi-a", "blocked", { kind: "tool-stuck", detail: "x", since: 1 });
		assert.equal(seen.at(-1), "blocked");
		assert.equal(s.get("pi-a").attempts, 1);
		s.setState("pi-a", "blocked", { kind: "tool-stuck", detail: "y", since: 2 });
		assert.equal(s.get("pi-a").attempts, 2);
	});

	test("addBlock 只留最近 20 条，并让上次判断失效", () => {
		const s = new Store();
		s.upsert("pi-a", {});
		s.setJudged("pi-a", { decision: "keep", reason: "旧" });
		for (let i = 0; i < 25; i++) s.addBlock("pi-a", { at: i, kind: "tool-stuck", detail: `#${i}` });
		assert.equal(s.get("pi-a").blocks.length, 20);
		assert.equal(s.get("pi-a").blocks.at(-1).detail, "#24");
		assert.equal(s.get("pi-a").judged, null, "新问题让旧判断失效");
	});

	test("list 按 updatedAt 倒序", async () => {
		const s = new Store();
		s.upsert("old", {});
		await new Promise((r) => setTimeout(r, 5));
		s.upsert("new", {});
		assert.deepEqual(
			s.list().map((t) => t.name),
			["new", "old"],
		);
	});

	test("nextSeq 单调递增", () => {
		const s = new Store();
		assert.equal(s.nextSeq(), 1);
		assert.equal(s.nextSeq(), 2);
	});
});

describe("白名单：委托给 settings", () => {
	test("没有 settings 时全部纳入", () => {
		const s = new Store();
		assert.ok(s.isManaged("任何会话"));
	});

	test("非空名单只纳入名单里的", () => {
		const settings = new Settings({ file: null, initialManaged: ["pi-a"] });
		const s = new Store({ settings });
		assert.ok(s.isManaged("pi-a"));
		assert.ok(!s.isManaged("pi-b"));
	});

	test("manage / unmanage 落到 settings", () => {
		const settings = new Settings({ file: null });
		const s = new Store({ settings });
		assert.deepEqual(s.manage("pi-a"), ["pi-a"]);
		assert.ok(s.isManaged("pi-a"));
		assert.deepEqual(s.unmanage("pi-a"), []);
		assert.ok(s.isManaged("pi-a"), "删空后回到「全纳入」");
	});

	test("同一个 settings 被新 Store 看到（配置是共享的）", () => {
		const settings = new Settings({ file: null });
		const a = new Store({ settings });
		a.manage("pi-a");
		const b = new Store({ settings });
		assert.deepEqual(b.listManaged(), ["pi-a"]);
	});
});
