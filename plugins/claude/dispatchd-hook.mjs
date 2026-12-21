#!/usr/bin/env node
// dispatchd -> Claude Code 命令 hook。
// 抄自 agentlink 的 plugins/claude/agentlink-hook.mjs：同样是 stdin JSON → 上报 → stdout JSON。
// 区别：方向反过来。这里是「Claude 有事件 → 报给调度台」，不是「relay 有消息 → 喂给 Claude」。
//
// 五个事件都调同一个脚本，事件名从 stdin 的 hook_event_name 读：
//   SessionStart / UserPromptSubmit -> turn_start
//   PreToolUse  -> tool_start
//   PostToolUse -> tool_end
//   Stop        -> settled（读 transcript 最后一条 assistant 文本，解析 RESULT:）
//                 + 若调度台有 nudge，返回 {decision:"block", reason} 让它继续一轮
//
// Env:
//   DISPATCHD_URL           默认 http://127.0.0.1:7788
//   DISPATCHD_NAME          调度台登记的名字 [必填]
//   DISPATCHD_CLAUDE_WAIT   Stop 时取命令的超时秒数，默认 3

import fs from "node:fs";

const BASE = (process.env.DISPATCHD_URL || "http://127.0.0.1:7788").replace(/\/+$/, "");
const NAME = (process.env.DISPATCHD_NAME || "").trim();
const WAIT_MS = Number(process.env.DISPATCHD_CLAUDE_WAIT ?? 3) * 1000;

const RESULT_RE = /RESULT:\s*(DONE|BLOCKED|PROGRESS)\b/i;

async function readStdin() {
	let data = "";
	for await (const chunk of process.stdin) data += chunk;
	return data;
}

function textOf(content) {
	if (!content) return "";
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
	return "";
}

/** 读 Claude transcript（JSONL），取最后一条 assistant 文本。 */
function lastAssistantText(path) {
	try {
		const raw = fs.readFileSync(path, "utf8");
		const lines = raw.split("\n").filter(Boolean);
		for (let i = lines.length - 1; i >= 0; i--) {
			let row;
			try {
				row = JSON.parse(lines[i]);
			} catch {
				continue;
			}
			const msg = row?.message || row;
			if ((row?.type === "assistant" || msg?.role === "assistant") && msg?.content) {
				const text = textOf(msg.content);
				if (text) return text;
			}
		}
	} catch {
		/* 读不到就算了 */
	}
	return "";
}

async function report(payload) {
	if (!NAME) return [];
	try {
		const ctrl = new AbortController();
		const t = setTimeout(() => ctrl.abort(), WAIT_MS);
		try {
			const res = await fetch(`${BASE}/api/report`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: NAME, agent: "claude", ...payload }),
				signal: ctrl.signal,
			});
			if (!res.ok) return [];
			const data = await res.json().catch(() => null);
			return Array.isArray(data?.commands) ? data.commands : [];
		} finally {
			clearTimeout(t);
		}
	} catch {
		return [];
	}
}

let out = {};
try {
	const raw = await readStdin();
	let input = {};
	try {
		input = raw.trim() ? JSON.parse(raw) : {};
	} catch {
		input = {};
	}

	const ev = String(input.hook_event_name || process.argv[2] || "");
	const cwd = input.cwd || process.cwd();
	const toolId = input.tool_use_id || input.tool_call_id || input.tool_name || "";

	if (ev === "SessionStart" || ev === "UserPromptSubmit") {
		await report({ event: "turn_start", cwd, sessionId: input.session_id || "" });
	} else if (ev === "PreToolUse") {
		await report({
			event: "tool_start",
			cwd,
			sessionId: input.session_id || "",
			toolCallId: toolId,
			toolName: input.tool_name || "",
		});
	} else if (ev === "PostToolUse") {
		await report({
			event: "tool_end",
			cwd,
			sessionId: input.session_id || "",
			toolCallId: toolId,
			toolName: input.tool_name || "",
		});
	} else if (ev === "Stop") {
		const text = lastAssistantText(input.transcript_path);
		const commands = await report({
			event: "settled",
			cwd,
			sessionId: input.session_id || "",
			text,
		});

		const nudge = commands.find((c) => c.action === "nudge" && c.body);
		if (nudge) {
			out = { decision: "block", reason: String(nudge.body) };
		} else if (!RESULT_RE.test(text) && !input.stop_hook_active) {
			// 没给 RESULT 就停：拦一次，逼它补结论。stop_hook_active 防死循环。
			out = {
				decision: "block",
				reason: "结束时没有给出 RESULT。补一行：RESULT: DONE 或 RESULT: BLOCKED kind=... q=\"...\"",
			};
		}
	}
} catch {
	out = {};
}

process.stdout.write(JSON.stringify(out ?? {}) + "\n");
process.exit(0);
