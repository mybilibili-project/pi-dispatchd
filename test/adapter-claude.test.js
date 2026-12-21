// adapter-claude.test.js —— Claude Code hook 适配器的沙箱测试。
// 真子进程喂 stdin、真调度台、临时 transcript 文件。零真 Claude。
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootDaemon, get, post, waitFor } from "./helpers/server.js";
import { runOnce } from "./helpers/spawn.js";
import { makeTempDir } from "./helpers/tmp.js";

const HOOK = "plugins/claude/dispatchd-hook.mjs";
const cleanups = [];
after(async () => {
	for (const fn of cleanups) await fn().catch(() => {});
});

function env(base, name) {
	return { DISPATCHD_URL: base, DISPATCHD_NAME: name, DISPATCHD_CLAUDE_WAIT: "1" };
}

function transcriptWith(text) {
	const dir = makeTempDir("dispatchd-claude-");
	const file = join(dir, "t.jsonl");
	writeFileSync(file, JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }) + "\n");
	return file;
}

describe("claude hook → 调度台", () => {
	test("UserPromptSubmit → turn_start", async () => {
		const d = await bootDaemon();
		cleanups.push(d.close);
		const r = await runOnce(HOOK, {
			env: env(d.base, "claude-a"),
			input: JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: "/work/a", session_id: "s1" }),
		});
		assert.equal(r.code, 0);
		assert.deepEqual(JSON.parse(r.stdout), {});

		const { json } = await waitFor(
			async () => {
				const x = await get(d.base, "/api/tasks/claude-a");
				return x.status === 200 ? x : null;
			},
			{ label: "task" },
		);
		assert.equal(json.state, "running");
		assert.equal(json.cwd, "/work/a");
		assert.equal(json.agent, "claude");
	});

	test("PreToolUse / PostToolUse → 工具起停", async () => {
		const d = await bootDaemon();
		cleanups.push(d.close);
		const base = env(d.base, "claude-t");

		await runOnce(HOOK, {
			env: base,
			input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "tu1", cwd: "/work/t" }),
		});
		let { json } = await waitFor(
			async () => {
				const x = await get(d.base, "/api/tasks/claude-t");
				return x.json?.tool?.name === "Bash" ? x : null;
			},
			{ label: "tool up" },
		);
		assert.equal(json.tool.toolCallId, "tu1");

		await runOnce(HOOK, {
			env: base,
			input: JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "tu1", cwd: "/work/t" }),
		});
		await waitFor(
			async () => {
				const x = await get(d.base, "/api/tasks/claude-t");
				return x.json?.tool === null;
			},
			{ label: "tool down" },
		);
	});

	test("Stop 有 RESULT → 放行 {}，任务 done", async () => {
		const d = await bootDaemon();
		cleanups.push(d.close);
		const tp = transcriptWith("干完了\nRESULT: DONE");
		const r = await runOnce(HOOK, {
			env: env(d.base, "claude-d"),
			input: JSON.stringify({ hook_event_name: "Stop", transcript_path: tp, cwd: "/work/d" }),
		});
		assert.deepEqual(JSON.parse(r.stdout), {});
		await waitFor(
			async () => (await get(d.base, "/api/tasks/claude-d")).json?.state === "done",
			{ label: "done" },
		);
	});

	test("Stop 没 RESULT → 返回 block 逼它补", async () => {
		const d = await bootDaemon();
		cleanups.push(d.close);
		const tp = transcriptWith("我干完了");
		const r = await runOnce(HOOK, {
			env: env(d.base, "claude-b"),
			input: JSON.stringify({ hook_event_name: "Stop", transcript_path: tp, cwd: "/work/b" }),
		});
		const out = JSON.parse(r.stdout);
		assert.equal(out.decision, "block");
		assert.match(out.reason, /RESULT/);
		await waitFor(
			async () => (await get(d.base, "/api/tasks/claude-b")).json?.state === "blocked",
			{ label: "blocked" },
		);
	});

	test("Stop 且有 nudge 命令 → block 并带命令正文", async () => {
		const d = await bootDaemon();
		cleanups.push(d.close);
		await runOnce(HOOK, {
			env: env(d.base, "claude-n"),
			input: JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: "/work/n" }),
		});
		await waitFor(async () => (await get(d.base, "/api/tasks/claude-n")).status === 200, { label: "task up" });
		await post(d.base, "/api/tasks/claude-n/answer", { body: "用 A 方案" });

		const tp = transcriptWith("RESULT: DONE");
		const r = await runOnce(HOOK, {
			env: env(d.base, "claude-n"),
			input: JSON.stringify({ hook_event_name: "Stop", transcript_path: tp, cwd: "/work/n" }),
		});
		const out = JSON.parse(r.stdout);
		assert.equal(out.decision, "block");
		assert.equal(out.reason, "用 A 方案");
	});

	test("调度台没起：hook 仍返回 {} 且退出 0", async () => {
		const r = await runOnce(HOOK, {
			env: { DISPATCHD_URL: "http://127.0.0.1:1", DISPATCHD_NAME: "claude-x" },
			input: JSON.stringify({ hook_event_name: "UserPromptSubmit" }),
		});
		assert.equal(r.code, 0);
		assert.deepEqual(JSON.parse(r.stdout), {});
	});
});
