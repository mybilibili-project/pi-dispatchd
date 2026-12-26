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

describe("订阅（SSE 推送用）", () => {
	test("入队时通知订阅者，带上名字和命令", () => {
		const q = new CommandQueue();
		const got = [];
		q.subscribe((name, cmd) => got.push([name, cmd.action]));
		q.push("pi-a", { action: "abort" });
		assert.deepEqual(got, [["pi-a", "abort"]]);
	});

	test("一个订阅者抛错不影响其它订阅者和入队", () => {
		const q = new CommandQueue();
		const got = [];
		q.subscribe(() => {
			throw new Error("boom");
		});
		q.subscribe((name, cmd) => got.push([name, cmd.action]));

		assert.equal(q.push("pi-a", { action: "continue" }), 1);
		assert.deepEqual(got, [["pi-a", "continue"]]);
		assert.equal(q.size("pi-a"), 1, "命令照样进队列（离线时不丢）");
	});

	test("退订后不再收到", () => {
		const q = new CommandQueue();
		const got = [];
		const off = q.subscribe((n, c) => got.push(c.action));
		q.push("pi-a", { action: "abort" });
		off();
		q.push("pi-a", { action: "keep" });
		assert.deepEqual(got, ["abort"]);
	});
});
