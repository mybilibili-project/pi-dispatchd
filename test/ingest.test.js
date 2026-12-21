import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { ingest } from "../src/ingest.js";
import { makeTempDir } from "./helpers/tmp.js";

const boot = () => new Store(makeTempDir("dispatchd-ingest-"));

describe("上报 → 台账", () => {
	test("tool_start 记录起始时间，tool_end 清掉", () => {
		const store = boot();
		const a = ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 1000);
		assert.equal(a.tool.name, "bash");
		assert.equal(a.tool.startedAt, 1000);

		const b = ingest(store, { name: "pi-a", event: "tool_end" }, 2000);
		assert.equal(b.tool, null);
	});

	test("工具结束时从 blocked 回到 running", () => {
		const store = boot();
		ingest(store, { name: "pi-a", event: "tool_start", toolName: "bash" }, 0);
		store.setState("pi-a", "blocked", { kind: "tool-stuck", detail: "x", since: 1 });

		ingest(store, { name: "pi-a", event: "tool_end" }, 2000);
		assert.equal(store.get("pi-a").state, "running");
		assert.equal(store.get("pi-a").blocker, null);
	});

	test("ui_prompt_start → human 阻塞，end 后恢复", () => {
		const store = boot();
		const t = ingest(store, { name: "pi-a", event: "ui_prompt_start", title: "要删吗" });
		assert.equal(t.state, "blocked");
		assert.equal(t.blocker.kind, "human");
		assert.equal(t.blocker.question, "要删吗");

		const u = ingest(store, { name: "pi-a", event: "ui_prompt_end" });
		assert.equal(u.state, "running");
	});

	test("settled → idle，不判完成也不判偷懒", () => {
		const store = boot();
		const t = ingest(store, { name: "pi-a", event: "settled", text: "干完了" });
		assert.equal(t.state, "idle");
		assert.equal(t.blocker, null);
		assert.equal(t.result, "干完了");
	});

	test("cwd / agent / sessionId / sessionFile 落到台账", () => {
		const store = boot();
		const t = ingest(store, {
			name: "pi-a",
			event: "turn_start",
			cwd: "/work/x",
			agent: "pi",
			sessionId: "s1",
			sessionFile: "/s/1.jsonl",
		});
		assert.equal(t.cwd, "/work/x");
		assert.equal(t.agent, "pi");
		assert.equal(t.sessionId, "s1");
		assert.equal(t.sessionFile, "/s/1.jsonl");
	});

	test("没有 name 直接报错", () => {
		const store = boot();
		assert.throws(() => ingest(store, { event: "turn_start" }), /name required/);
	});
});
