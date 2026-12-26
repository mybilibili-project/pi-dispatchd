// render.test.js —— 纯渲染：时间格式 + 台账表格。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fmtDur, pad, renderTable } from "../src/render.js";

describe("fmtDur", () => {
	test("秒级", () => {
		assert.equal(fmtDur(0), "0s");
		assert.equal(fmtDur(999), "1s", "四舍五入到秒");
		assert.equal(fmtDur(59_400), "59s");
	});

	test("分钟级带余秒", () => {
		assert.equal(fmtDur(60_000), "1m 0s");
		assert.equal(fmtDur(90_000), "1m 30s");
		assert.equal(fmtDur(3_599_000), "59m 59s");
	});

	test("小时级带余分", () => {
		assert.equal(fmtDur(3_600_000), "1h 0m");
		assert.equal(fmtDur(3_725_000), "1h 2m");
		assert.equal(fmtDur(7_320_000), "2h 2m");
	});

	test("异常输入不产出 NaN", () => {
		assert.equal(fmtDur(-5), "0s", "负数按 0 算");
		assert.equal(fmtDur(undefined), "0s");
		assert.equal(fmtDur("abc"), "0s");
	});
});

describe("pad", () => {
	test("补空格到宽度，超长截断", () => {
		assert.equal(pad("ab", 4), "ab  ");
		assert.equal(pad("abcdef", 3), "abc");
		assert.equal(pad(null, 2), "  ");
	});
});

describe("renderTable", () => {
	test("空台账给一句人话", () => {
		assert.deepEqual(renderTable([]), ["没有需要看的会话。"]);
		assert.deepEqual(renderTable(null), ["没有需要看的会话。"]);
	});

	test("表头 + 一行数据，列对齐", () => {
		const now = 1_000_000;
		const lines = renderTable([{ name: "pi-a", state: "blocked", blocker: { kind: "round-review", since: now - 130_000 } }], now);
		assert.match(lines[0], /^NAME\s+STATE\s+KIND\s+SINCE\s+BLOCKS\s+CWD$/);
		assert.match(lines[1], /pi-a/);
		assert.match(lines[1], /blocked/);
		assert.match(lines[1], /round-review/, "场景名不能被截断");
		assert.match(lines[1], /2m 10s/);
	});

	test("没有 blocker 时按 updatedAt 算时长，kind 打 -", () => {
		const now = 1_000_000;
		const lines = renderTable([{ name: "pi-a", state: "running", updatedAt: now - 5_000, cwd: "/w" }], now);
		assert.match(lines[1], /- /);
		assert.match(lines[1], /5s/);
		assert.match(lines[1], /\/w/);
	});

	test("缺 cwd 时打 -", () => {
		const lines = renderTable([{ name: "pi-a", state: "idle", updatedAt: 0 }], 1);
		assert.match(lines[1], /-$/);
	});

	test("多行按顺序输出", () => {
		const lines = renderTable([
			{ name: "pi-a", state: "idle", updatedAt: 0 },
			{ name: "pi-b", state: "blocked", blocker: { kind: "tool-stuck", since: 0 } },
		], 1000);
		assert.equal(lines.length, 3);
		assert.match(lines[1], /pi-a/);
		assert.match(lines[2], /pi-b/);
	});
});

describe("renderTable：会话退出", () => {
	test("exited 会话照常显示状态，不再挂着 kind", () => {
		const lines = renderTable([{ name: "pi-a", state: "exited", updatedAt: 0, cwd: "/w" }], 1000);
		assert.match(lines[1], /exited/);
		assert.match(lines[1], /- /);
	});
});
