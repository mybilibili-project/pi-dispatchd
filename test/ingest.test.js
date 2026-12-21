import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/store.js";
import { ingest, parseResult } from "../src/ingest.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "dispatchd-"));

test("parseResult: DONE", () => {
	assert.deepEqual(parseResult("blah\nRESULT: DONE"), { kind: "DONE", question: "" });
});

test("parseResult: BLOCKED 带问题", () => {
	const r = parseResult(`RESULT: BLOCKED kind=human_decision q="要不要砍掉旧密码登录" options="砍|不砍"`);
	assert.equal(r.kind, "BLOCKED");
	assert.equal(r.question, "要不要砍掉旧密码登录");
});

test("parseResult: 没有 RESULT 返回 null", () => {
	assert.equal(parseResult("我干完了"), null);
});

test("settled 没有 RESULT → semantic 阻塞（治懒）", () => {
	const store = new Store(tmp());
	const t = ingest(store, { name: "pi-a", event: "settled", text: "我干完了" });
	assert.equal(t.state, "blocked");
	assert.equal(t.blocker.kind, "semantic");
});

test("settled 有 DONE → done", () => {
	const store = new Store(tmp());
	const t = ingest(store, { name: "pi-a", event: "settled", text: "RESULT: DONE" });
	assert.equal(t.state, "done");
	assert.equal(t.blocker, null);
});

test("tool_start 记录起始时间，tool_end 清掉", () => {
	const store = new Store(tmp());
	const a = ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1000);
	assert.equal(a.tool.name, "bash");
	assert.equal(a.tool.startedAt, 1000);
	const b = ingest(store, { name: "pi-a", event: "tool_end" }, 2000);
	assert.equal(b.tool, null);
});

test("ui_prompt_start → human 阻塞", () => {
	const store = new Store(tmp());
	const t = ingest(store, { name: "pi-a", event: "ui_prompt_start", title: "要删吗" });
	assert.equal(t.state, "blocked");
	assert.equal(t.blocker.kind, "human");
	assert.equal(t.blocker.question, "要删吗");
});

test("cwd/agent/sessionId 落到台账", () => {
	const store = new Store(tmp());
	const t = ingest(store, {
		name: "pi-a",
		event: "turn_start",
		cwd: "/work/x",
		agent: "pi",
		sessionId: "s1",
	});
	assert.equal(t.cwd, "/work/x");
	assert.equal(t.agent, "pi");
	assert.equal(t.sessionId, "s1");
});

test("没有 name 直接报错", () => {
	const store = new Store(tmp());
	assert.throws(() => ingest(store, { event: "turn_start" }), /name required/);
});
