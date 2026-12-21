import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { CommandQueue } from "../src/commands.js";

describe("命令通道", () => {
	test("push 累加，drain 取走即清空", () => {
		const q = new CommandQueue();
		assert.equal(q.push("pi-a", { action: "abort" }), 1);
		assert.equal(q.push("pi-a", { action: "nudge", body: "x" }), 2);
		assert.equal(q.size("pi-a"), 2);
		const got = q.drain("pi-a");
		assert.equal(got.length, 2);
		assert.equal(got[0].action, "abort");
		assert.ok(Number.isFinite(got[0].at), "带时间戳");
		assert.equal(q.size("pi-a"), 0);
	});

	test("不同名字互不干扰", () => {
		const q = new CommandQueue();
		q.push("a", { action: "abort" });
		q.push("b", { action: "abort" });
		assert.equal(q.drain("a").length, 1);
		assert.equal(q.size("b"), 1);
	});

	test("drain 不存在的名字返回空数组", () => {
		const q = new CommandQueue();
		assert.deepEqual(q.drain("nobody"), []);
	});
});
