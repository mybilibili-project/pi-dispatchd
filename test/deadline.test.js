// deadline.test.js —— 事件武装的一次性截止时间：到点触发一次，取消后不触发，空闲时零定时器。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createDeadlines } from "../src/deadline.js";

/** 手动时钟：把 setTimeout/clearTimeout 换掉，测试不依赖真实时间。 */
function fakeClock() {
	let seq = 0;
	const timers = new Map();
	return {
		setTimer: (fn, ms) => {
			const id = ++seq;
			timers.set(id, { fn, ms });
			return id;
		},
		clearTimer: (id) => timers.delete(id),
		/** 触发所有已挂的定时器 */
		fireAll: () => {
			const all = [...timers.values()];
			timers.clear();
			for (const t of all) t.fn();
		},
		pending: () => timers.size,
		only: () => [...timers.values()][0],
	};
}

const boot = (ms = 1000) => {
	const fired = [];
	const clock = fakeClock();
	const d = createDeadlines({
		ms,
		onFire: (name) => fired.push(name),
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
	});
	return { d, clock, fired };
};

describe("截止时间：事件武装，不轮询", () => {
	test("arm 挂一个定时器，到点触发一次", () => {
		const { d, clock, fired } = boot(1000);
		assert.equal(clock.pending(), 0, "初始零定时器");

		d.arm("pi-a");
		assert.equal(clock.pending(), 1);
		assert.equal(clock.only().ms, 1000);

		clock.fireAll();
		assert.deepEqual(fired, ["pi-a"]);
		assert.equal(clock.pending(), 0, "触发后自毁");
	});

	test("disarm 后不触发", () => {
		const { d, clock, fired } = boot();
		d.arm("pi-a");
		d.disarm("pi-a");
		assert.equal(clock.pending(), 0);
		clock.fireAll();
		assert.deepEqual(fired, []);
	});

	test("重复 arm 同一个名字 = 替换，不是叠加", () => {
		const { d, clock, fired } = boot();
		d.arm("pi-a");
		d.arm("pi-a");
		assert.equal(clock.pending(), 1);
		assert.equal(d.size(), 1);
		clock.fireAll();
		assert.deepEqual(fired, ["pi-a"], "只触发一次");
	});

	test("可以临时覆盖阈值（arm 第二参数）", () => {
		const { d, clock } = boot(5000);
		d.arm("pi-a", 10);
		assert.equal(clock.only().ms, 10);
	});

	test("不同会话各挂各的", () => {
		const { d, clock, fired } = boot();
		d.arm("pi-a");
		d.arm("pi-b");
		assert.equal(d.size(), 2);
		clock.fireAll();
		assert.deepEqual(fired.sort(), ["pi-a", "pi-b"]);
	});

	test("clear 清空全部", () => {
		const { d, clock, fired } = boot();
		d.arm("pi-a");
		d.arm("pi-b");
		d.clear();
		assert.equal(clock.pending(), 0);
		clock.fireAll();
		assert.deepEqual(fired, []);
	});

	test("onFire 抛错不外泄", () => {
		const clock = fakeClock();
		const d = createDeadlines({
			ms: 10,
			onFire: () => {
				throw new Error("boom");
			},
			setTimer: clock.setTimer,
			clearTimer: clock.clearTimer,
		});
		d.arm("pi-a");
		assert.doesNotThrow(() => clock.fireAll());
	});

	test("disarm 不存在的名字是空操作", () => {
		const { d, clock } = boot();
		assert.doesNotThrow(() => d.disarm("nobody"));
		assert.equal(clock.pending(), 0);
	});
});
