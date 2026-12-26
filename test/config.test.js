// config.test.js —— 纯策略：watch 等待秒数的夹取。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { clampWait } from "../src/config.js";

describe("clampWait", () => {
	test("缺省 20 秒", () => {
		assert.equal(clampWait(undefined), 20);
		assert.equal(clampWait(null), 20);
	});

	test("夹在 0..300", () => {
		assert.equal(clampWait(0), 0);
		assert.equal(clampWait(5), 5);
		assert.equal(clampWait(-3), 0);
		assert.equal(clampWait(9999), 300);
		assert.equal(clampWait("60"), 60);
	});

	test("非数字回落到默认", () => {
		assert.equal(clampWait("abc"), 20);
		assert.equal(clampWait(NaN), 20);
		assert.equal(clampWait(Infinity), 20);
	});
});
