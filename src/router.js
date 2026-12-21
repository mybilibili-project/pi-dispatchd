// 调度循环：只读台账，只记账，不做任何处置。
// 杀不杀由监工（或人）用 CLI 决定；调度台自己永远不动手。
import { HUNG_MS, STALE_MS } from "./config.js";

/**
 * 纯判定：给定任务与阈值，返回应该改成什么。不改返回 null。
 */
export function classify(task, nowMs, { hungMs = HUNG_MS, staleMs = STALE_MS } = {}) {
	if (!task) return null;
	if (task.state === "done" || task.state === "failed") return null;
	// 侧车适配器没有事件源，看不到内部状态，不判 stuck
	if (task.external) return null;

	// 工具在飞且超时 → hung。这是最恶劣的一种：没有任何事件会告诉你它卡了。
	if (task.tool && Number.isFinite(task.tool.startedAt) && nowMs - task.tool.startedAt > hungMs) {
		const secs = Math.round((nowMs - task.tool.startedAt) / 1000);
		return { kind: "hung", question: `工具 ${task.tool.name} 已运行 ${secs}s 无返回` };
	}

	// 整轮长时间无事件 → stuck
	if (task.state === "running" && nowMs - task.updatedAt > staleMs) {
		const secs = Math.round((nowMs - task.updatedAt) / 1000);
		return { kind: "stuck", question: `${secs}s 无进展` };
	}

	return null;
}

export function createRouter(store, { hungMs = HUNG_MS, staleMs = STALE_MS, log = console.log } = {}) {
	function tick(nowMs = Date.now()) {
		const actions = [];
		for (const task of store.list()) {
			const verdict = classify(task, nowMs, { hungMs, staleMs });
			if (!verdict) continue;

			// 同一类阻塞：不重复记账
			const same = task.state === "blocked" && task.blocker?.kind === verdict.kind;
			if (same) continue;

			store.setState(task.name, "blocked", { kind: verdict.kind, question: verdict.question, since: nowMs });
			store.addBlock(task.name, {
				at: nowMs,
				kind: verdict.kind,
				tool: task.tool?.name || "",
				question: verdict.question,
			});
			const anomaly = {
				seq: store.nextSeq(),
				name: task.name,
				kind: verdict.kind,
				question: verdict.question,
				at: nowMs,
			};
			// 只广播，不处置。监工用 watch 长轮询取走。
			store.emit("anomaly", anomaly);
			actions.push(anomaly);
			log(`[anomaly] #${anomaly.seq} ${task.name} kind=${verdict.kind} ${verdict.question}`);
		}
		return actions;
	}
	return { tick };
}
