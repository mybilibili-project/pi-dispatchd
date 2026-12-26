// mock-pi.js —— 假 pi agent：按真实 pi 的事件顺序驱动扩展，用来模拟「两个 agent 并行」。
//
// 真实顺序（packages/agent/src/agent-loop.ts）：
//   session_start
//   agent_start → turn_start → (tool_execution_start → tool_execution_end)* → turn_end → agent_settled
// 卡死 = 工具起了但永远不结束、也永远不 settle。
export function makeMockPi({ sessionId = "sid", cwd = "/work", idle = true } = {}) {
	const handlers = new Map();
	const commands = new Map();
	const sent = [];
	const aborts = [];
	const notices = [];
	let isIdle = idle;
	let abortThrows = false;

	const ctx = {
		sessionManager: {
			getSessionId: () => sessionId,
			getCwd: () => cwd,
			getSessionFile: () => `/sessions/${sessionId}.jsonl`,
		},
		cwd,
		isIdle: () => isIdle,
		abort: () => {
			if (abortThrows) throw new Error("extension ctx is stale");
			aborts.push(Date.now());
			isIdle = true;
		},
		ui: { notify: (text) => notices.push(text) },
	};

	const pi = {
		on: (event, fn) => handlers.set(event, fn),
		sendMessage: (msg, opts) => sent.push({ msg, opts }),
		registerCommand: (name, def) => commands.set(name, def),
		// 插件目前不用，但真实 API 有；留着免得将来加了就炸
		appendEntry: () => {},
		getActiveTools: () => [],
		setActiveTools: () => {},
	};

	async function fire(event, payload = {}) {
		const fn = handlers.get(event);
		if (fn) await fn(payload, ctx);
	}

	return {
		pi,
		ctx,
		handlers,
		commands,
		sent,
		aborts,
		notices,
		fire,
		setIdle: (v) => {
			isIdle = v;
		},
		setAbortThrows: (v) => {
			abortThrows = v;
		},

		async sessionStart(reason = "startup") {
			isIdle = true;
			await fire("session_start", { reason });
		},

		async sessionShutdown() {
			await fire("session_shutdown", { reason: "quit" });
		},

		/** 像人一样敲 /supervise <目标> */
		async supervise(objective) {
			const def = commands.get("supervise");
			if (!def) throw new Error("插件没注册 /supervise");
			await def.handler(objective, ctx);
		},

		/**
		 * 跑一个完整回合：N 个工具 + 一条 assistant 文本，最后真的停下来。
		 * keepToolOpen=true 时最后一个工具永远不结束（模拟卡死）。
		 */
		async round({ tools = [], text = "", keepToolOpen = false } = {}) {
			isIdle = false;
			await fire("agent_start");
			await fire("turn_start", { turnIndex: 0, timestamp: Date.now() });
			for (const [i, t] of tools.entries()) {
				const id = t.id || `c${i}`;
				await fire("tool_execution_start", { toolCallId: id, toolName: t.name || "bash" });
				const hung = keepToolOpen && i === tools.length - 1;
				if (!hung) {
					await fire("tool_execution_end", {
						toolCallId: id,
						toolName: t.name || "bash",
						isError: Boolean(t.error),
						durationMs: t.ms ?? 5,
					});
				}
			}
			if (text) {
				await fire("message_end", { message: { role: "assistant", content: [{ type: "text", text }] } });
			}
			await fire("turn_end", {
				turnIndex: 0,
				message: { role: "assistant" },
				toolResults: [],
				outcome: "completed",
			});
			if (keepToolOpen) return; // 卡住的会话不会 settle
			await fire("agent_settled", { aborted: false });
			isIdle = true;
		},
	};
}
