/**
 * agent-dispatchd —— pi 扩展：把会话状态推给调度台。
 *
 * 设计约束（见 DESIGN.md）：
 * - 只上报，不注入消息、不改请求行为
 * - 任何 handler 失败都不能弄坏 pi（全 try/catch）
 * - 闭包不捕获 ctx：用模块级 liveCtx，防 stale ctx 崩溃（pi-retry-kit 2026-11-07 事故）
 *
 * 安装：拷到 ~/.pi/agent/extensions/，或 pi -e plugins/pi/agent-dispatchd.js
 * 名字：环境变量 DISPATCHD_NAME（调度台登记的名字）
 */
const BASE = (process.env.DISPATCHD_URL || "http://127.0.0.1:7788").replace(/\/+$/, "");
const POLL_MS = Number(process.env.DISPATCHD_POLL_MS || 3000);

function textOf(message) {
	if (!message) return "";
	if (typeof message.content === "string") return message.content;
	if (Array.isArray(message.content)) {
		return message.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
	}
	return "";
}

export default function (pi) {
	let name = process.env.DISPATCHD_NAME || "";
	let sessionId = "";
	let cwd = "";
	let liveCtx = null;
	let lastText = "";
	let watchTimer = null;

	async function report(payload) {
		if (!name) return;
		try {
			const res = await fetch(`${BASE}/api/report`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name, sessionId, cwd, agent: "pi", ...payload }),
			});
			const body = await res.json().catch(() => null);
			if (body?.commands?.length) runCommands(body.commands);
		} catch {
			// 调度台没起：静默，绝不影响 pi
		}
	}

	function runCommands(commands) {
		for (const c of commands) {
			if (c.action !== "abort") continue;
			try {
				if (!liveCtx || liveCtx.isIdle?.() === true) continue;
				liveCtx.abort();
			} catch {
				// stale ctx：忽略。宁可漏杀一次，也不能弄崩 pi。
			}
		}
	}

	/** 只在工具在飞时轮询命令通道（工具挂死时这是唯一的控制路径） */
	function startWatch() {
		if (watchTimer) return;
		watchTimer = setInterval(async () => {
			try {
				const res = await fetch(`${BASE}/api/commands?name=${encodeURIComponent(name)}`);
				const body = await res.json();
				if (body?.commands?.length) runCommands(body.commands);
			} catch {
				// 静默
			}
		}, POLL_MS);
		watchTimer.unref?.();
	}

	function stopWatch() {
		if (watchTimer) {
			clearInterval(watchTimer);
			watchTimer = null;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		try {
			liveCtx = ctx;
			sessionId = ctx?.sessionManager?.getSessionId?.() || "";
			cwd = ctx?.sessionManager?.getCwd?.() || ctx?.cwd || "";
			await report({ event: "turn_start" });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("session_shutdown", async () => {
		stopWatch();
		liveCtx = null;
	});

	pi.on("message_end", async (event) => {
		try {
			if (event?.message?.role === "assistant") lastText = textOf(event.message);
		} catch {
			/* 忽略 */
		}
	});

	pi.on("agent_start", async (_event, ctx) => {
		try {
			liveCtx = ctx;
			await report({ event: "turn_start" });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		try {
			liveCtx = ctx;
			await report({
				event: "tool_start",
				toolCallId: event?.toolCallId,
				toolName: event?.toolName,
			});
			startWatch();
		} catch {
			/* 忽略 */
		}
	});

	pi.on("tool_execution_update", async (event, ctx) => {
		try {
			liveCtx = ctx;
			await report({ event: "tool_update", toolCallId: event?.toolCallId, toolName: event?.toolName });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		try {
			liveCtx = ctx;
			await report({ event: "tool_end", toolCallId: event?.toolCallId, toolName: event?.toolName });
			stopWatch();
		} catch {
			/* 忽略 */
		}
	});

	pi.on("ui_prompt_start", async (event, ctx) => {
		try {
			liveCtx = ctx;
			await report({ event: "ui_prompt_start", title: event?.title || event?.kind || "" });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("ui_prompt_end", async (_event, ctx) => {
		try {
			liveCtx = ctx;
			await report({ event: "ui_prompt_end" });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("agent_settled", async (_event, ctx) => {
		try {
			liveCtx = ctx;
			stopWatch();
			await report({ event: "settled", text: lastText });
		} catch {
			/* 忽略 */
		}
	});
}
