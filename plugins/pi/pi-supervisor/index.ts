// @ts-nocheck
/**
 * pi-supervisor —— pi 扩展：只上报状态，只执行 abort。
 * 判断权不在插件、也不在调度台，而在监工（用 CLI 下令）。
 *
 * 设计约束（见 DESIGN.md）：
 * - 只上报状态、只执行 abort；不往会话里塞任何消息，不改请求行为
 * - 任何 handler 失败都不能弄坏 pi（全 try/catch）
 * - 闭包不捕获 ctx：用模块级 liveCtx，防 stale ctx 崩溃（pi-retry-kit 2026-11-07 事故）
 *
 * 安装：拷到 ~/.pi/agent/extensions/，或 pi -e plugins/pi/pi-supervisor.js
 * 名字：环境变量 SUPERVISOR_NAME（调度台登记的名字）
 */
const BASE = (process.env.SUPERVISOR_URL || "http://127.0.0.1:7788").replace(/\/+$/, "");
const POLL_MS = Number(process.env.SUPERVISOR_POLL_MS || 3000);

function textOf(message) {
	if (!message) return "";
	if (typeof message.content === "string") return message.content;
	if (Array.isArray(message.content)) {
		return message.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
	}
	return "";
}

export default function (pi) {
	let name = process.env.SUPERVISOR_NAME || "";
	let sessionId = "";
	let sessionFile = "";
	let cwd = "";
	let liveCtx = null;
	let lastText = "";
	let objective = null; // 终极目标只在监工台账里，模型侧不常驻
	let rounds = 0;
	let timer = null;
	// 监工会话自身不受监管：不报、不轮询、不接命令
	const supervised = name && name === (process.env.SUPERVISOR_SELF || "");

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
				// 中止是终态：不再上报回合（不管当时在不在跑）
				objective = null;
				try {
					if (!liveCtx || liveCtx.isIdle?.() === true) continue;
					liveCtx.abort();
				} catch {
					// stale ctx：忽略。宁可漏杀一次，也不能弄崩 pi。
				}
				continue;
			}
			// 监工下令继续：只注入【一句】具体指令，不重发目标全文
			if (c.action === "continue") {
				try {
					pi.sendMessage(
						{ customType: "supervisor", content: c.text || "继续。", display: true },
						{ triggerTurn: true, deliverAs: "followUp" },
					);
				} catch {
					/* 忽略 */
				}
				continue;
			}
			// 监工确认完成：解除监管，不再上报
			if (c.action === "done") {
				objective = null;
			}
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		try {
			liveCtx = ctx;
			sessionId = ctx?.sessionManager?.getSessionId?.() || "";
			sessionFile = ctx?.sessionManager?.getSessionFile?.() || "";
			cwd = ctx?.sessionManager?.getCwd?.() || ctx?.cwd || "";
			// 没设 SUPERVISOR_NAME 时用会话 id 派生，reload 后不需要改环境变量
			if (!name && sessionId) name = `pi-${sessionId.slice(0, 8)}`;
			startPoll();
			await report({ event: "turn_start" });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("session_shutdown", async () => {
		// 会话退出：告诉调度台，否则台账里会留一堆已关闭的会话
		await report({ event: "bye" });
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
			// 回合真正结束（模型停了，控制权交还）→ 交给监工看要不要继续
			if (objective) await report({ event: "round", objective, text: lastText, rounds: ++rounds });
		} catch {
			/* 忽略 */
		}
	});

	// /supervise <目标>：登记目标 → 纳入监管；之后每个回合结束都由监工判断是否继续
	pi.registerCommand("supervise", {
		description: "把当前会话交给监工：目标写进台账，每回合结束由监工判断是否继续",
		handler: async (args, ctx) => {
			const text = String(args || "").trim();
			if (!text || text === "off" || text === "stop") {
				objective = null;
				await report({ event: "release" });
				ctx.ui.notify("已退出监管。", "info");
				return;
			}
			objective = text;
			rounds = 0;
			await report({ event: "register", objective });
			ctx.ui.notify(`已交给监工，目标：${text.slice(0, 60)}`, "info");
		},
	});
}
