// @ts-nocheck
import piGoal from "./goal";

/**
 * agent-dispatchd —— pi 扩展：只上报状态，只执行 abort。
 * 判断权不在插件、也不在调度台，而在监工（用 CLI 下令）。
 *
 * 设计约束（见 DESIGN.md）：
 * - 只上报状态、只执行 abort；不往会话里塞任何消息，不改请求行为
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
	let sessionFile = "";
	let cwd = "";
	let liveCtx = null;
	let lastText = "";
	let timer = null;
	// 监工会话自身不受监管：不报、不轮询、不接命令
	const supervised = name && name === (process.env.DISPATCHD_SUPERVISOR || "");

	async function report(payload) {
		if (!name || supervised) return;
		try {
			const res = await fetch(`${BASE}/api/report`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name, sessionId, sessionFile, cwd, agent: "pi", ...payload }),
			});
			const body = await res.json().catch(() => null);
			if (body?.commands?.length) runCommands(body.commands);
		} catch {
			// 调度台没起：静默，绝不影响 pi
		}
	}

	/**
	 * 命令通道：常驻轮询。工具在飞时它是唯一能下发 abort 的路径；
	 * 唯一用途：让监工下令的 abort 能到达这个进程。
	 */
	function startPoll() {
		if (timer || !name || supervised) return;
		timer = setInterval(async () => {
			try {
				const res = await fetch(`${BASE}/api/commands?name=${encodeURIComponent(name)}`);
				const body = await res.json();
				if (body?.commands?.length) runCommands(body.commands);
			} catch {
				// 静默
			}
		}, POLL_MS);
		timer.unref?.();
	}

	function stopPoll() {
		if (timer) {
			clearInterval(timer);
			timer = null;
		}
	}

	function runCommands(commands) {
		for (const c of commands) {
			if (c.action === "abort") {
				try {
					if (!liveCtx || liveCtx.isIdle?.() === true) continue;
					liveCtx.abort();
				} catch {
					// stale ctx：忽略。宁可漏杀一次，也不能弄崩 pi。
				}
				continue;
			}
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		try {
			liveCtx = ctx;
			sessionId = ctx?.sessionManager?.getSessionId?.() || "";
			sessionFile = ctx?.sessionManager?.getSessionFile?.() || "";
			cwd = ctx?.sessionManager?.getCwd?.() || ctx?.cwd || "";
			// 没设 DISPATCHD_NAME 时用会话 id 派生，reload 后不需要改环境变量
			if (!name && sessionId) name = `pi-${sessionId.slice(0, 8)}`;
			startPoll();
			await report({ event: "turn_start" });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("session_shutdown", async () => {
		stopPoll();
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
			await report({ event: "tool_start", toolCallId: event?.toolCallId, toolName: event?.toolName });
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
			await report({ event: "settled", text: lastText });
		} catch {
			/* 忽略 */
		}
	});
	// 挂载 goal 模式：只有用户显式 /goal 才生效，不影响上报
	try {
		piGoal(pi);
	} catch {
		/* goal 加载失败不影响上报 */
	}
}
