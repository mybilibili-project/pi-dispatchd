// scenarios.test.js —— 场景表本身的契约：谁触发、要什么材料、监工能用什么。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS, byId, deadlineScenarios, eventScenarios } from "../src/scenarios/index.js";
import toolStuck from "../src/scenarios/tool-stuck.js";
import roundReview from "../src/scenarios/round-review.js";

describe("场景表契约", () => {
	test("每个场景都有完整字段", () => {
		for (const s of SCENARIOS) {
			for (const k of ["id", "label", "trigger", "requires", "detail", "review", "decisions"]) {
				assert.ok(s[k] !== undefined, `${s.id} 缺 ${k}`);
			}
			assert.ok(["event", "deadline"].includes(s.trigger), `${s.id} trigger 非法`);
			assert.equal(typeof s.detail, "function");
			assert.equal(typeof s.review, "function");
			assert.equal(typeof s.requires, "function");
			assert.ok(Array.isArray(s.review({})), `${s.id} review 必须返回数组`);
		}
	});

	test("event 场景必须声明 on（事件名）", () => {
		for (const s of eventScenarios()) assert.equal(typeof s.on, "string", `${s.id} 缺 on`);
	});

	test("byId 取得到，取不到返回 null", () => {
		assert.equal(byId("tool-stuck").id, "tool-stuck");
		assert.equal(byId("nope"), null);
	});

	test("两个触发类别不重叠", () => {
		const ids = [...eventScenarios(), ...deadlineScenarios()].map((s) => s.id).sort();
		assert.deepEqual(ids, SCENARIOS.map((s) => s.id).sort());
	});
});

describe("tool-stuck", () => {
	test("没有工具在飞 → requires false", () => {
		assert.equal(toolStuck.requires({ tool: null }), false);
		assert.equal(toolStuck.requires({}), false);
		assert.equal(toolStuck.requires({ tool: { name: "bash", startedAt: 0 } }), true);
	});

	test("detail 带工具名和已运行秒数", () => {
		const t = { tool: { name: "bash", startedAt: Date.now() - 320_000 } };
		assert.match(toolStuck.detail(t), /bash/);
		assert.match(toolStuck.detail(t), /32[01]s/);
	});

	test("subject = 工具调用 id（同名工具不同次调用不互相吞）", () => {
		assert.equal(toolStuck.subject({ tool: { name: "bash", toolCallId: "c1" } }), "c1");
		assert.equal(toolStuck.subject({ tool: { name: "bash" } }), "bash");
	});

	test("监工只有 abort / keep", () => {
		assert.deepEqual(toolStuck.decisions, ["abort", "keep"]);
	});
});

describe("round-review", () => {
	test("没登记目标 → requires false", () => {
		assert.equal(roundReview.requires({}), false);
		assert.equal(roundReview.requires({ objective: null }), false);
		assert.equal(roundReview.requires({ objective: "统一 seen" }), true);
	});

	test("detail 带回合号", () => {
		assert.match(roundReview.detail({ rounds: 3 }), /第 3 回合/);
		assert.match(roundReview.detail({}), /第 1 回合/, "缺省算第 1 回合");
	});

	test("材料只有目标 + 最后一条消息，多行缩进", () => {
		const lines = roundReview.review({ objective: "统一 seen", rounds: 2, lastText: "第一行\n第二行" });
		const text = lines.join("\n");
		assert.match(text, /目标: 统一 seen/);
		assert.match(text, /回合: 第 2 回合/);
		assert.match(text, /第一行/);
		assert.match(text, /第二行/);
		assert.match(text, /\n {2}第二行/, "多行要缩进，监工一眼能看清");
		assert.doesNotMatch(text, /sessionFile/, "不给会话文件");
	});

	test("最后一条消息为空时不崩", () => {
		const lines = roundReview.review({ objective: "g", rounds: 1, lastText: "" });
		assert.ok(lines.length > 0);
	});

	test("监工可以 continue / done / abort", () => {
		assert.deepEqual(roundReview.decisions, ["continue", "done", "abort"]);
	});

	test("subject = 回合号（每回合各记一次）", () => {
		assert.equal(roundReview.subject({ rounds: 7 }), 7);
		assert.equal(roundReview.subject({}), 1);
	});
});
