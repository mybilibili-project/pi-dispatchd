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
/** 断线重连退避的起点/上限（不是轮询：连接活着的时候一个定时器都没有） */
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;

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
	let streamAbort = null; // 命令通道：一条常驻 SSE 连接
	let streamRetry = null;
	let retryMs = RETRY_MIN_MS;
	let shuttingDown = false;
	// 监工会话自身不受监管：不报、不接命令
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
	 * 命令通道：一条常驻 SSE 连接，调度台有命令就往下推。
	 * 空闲时零定时器；只有在连接真的断了才按退避重连（1s → 2s → … → 30s）。
	 */
	async function ensureStream() {
		if (supervised || !name || shuttingDown || streamAbort) return;
		const ac = new AbortController();
		streamAbort = ac;
		try {
			const res = await fetch(`${BASE}/api/stream?name=${encodeURIComponent(name)}`, {
				headers: { accept: "text/event-stream" },
				signal: ac.signal,
			});
			if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
			retryMs = RETRY_MIN_MS; // 连上了就重置退避
			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			let buf = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buf += decoder.decode(value, { stream: true });
				let cut;
				while ((cut = buf.indexOf("\n\n")) >= 0) {
					const chunk = buf.slice(0, cut);
					buf = buf.slice(cut + 2);
					for (const line of chunk.split("\n")) {
						if (!line.startsWith("data:")) continue;
						try {
							const payload = JSON.parse(line.slice(5).trim());
							if (payload?.commands?.length) runCommands(payload.commands);
						} catch {
							// 坏行：忽略
						}
					}
				}
			}
		} catch {
			// 连不上 / 被 abort：交给下面的重连逻辑
		} finally {
			streamAbort = null;
		}
		if (shuttingDown) return;
		// 连接断了就重连（调度台重启、网络抖动都算）。
		// 退避只为了不在连不上时死循环：连上过一次就重置回 1s。
		streamRetry = setTimeout(() => {
			streamRetry = null;
			ensureStream();
		}, retryMs);
		streamRetry.unref?.();
		retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
	}

	function stopStream() {
		shuttingDown = true;
		if (streamRetry) {
			clearTimeout(streamRetry);
			streamRetry = null;
		}
		try {
			streamAbort?.abort();
		} catch {
			// 忽略
		}
		streamAbort = null;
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
			ensureStream();
			await report({ event: "turn_start" });
		} catch {
			/* 忽略 */
		}
	});

	pi.on("session_shutdown", async () => {
		// 会话退出：告诉调度台，否则台账里会留一堆已关闭的会话
		await report({ event: "bye" });
		stopStream();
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
			ensureStream(); // 断线了就在这会话真正动起来时补上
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
			ensureStream();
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
