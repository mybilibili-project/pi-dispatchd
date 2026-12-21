// 调度循环：只读台账，不碰 agent。
import { HUNG_MS, STALE_MS } from "./config.js";

/**
 * 纯判定：给定任务与阈值，返回应该改成什么。
 * 不改返回 null。
 */
export function classify(task, nowMs, { hungMs = HUNG_MS, staleMs = STALE_MS } = {}) {
	if (!task) return null;
	if (task.state === "done" || task.state === "failed") return null;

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
			// 已经是同一类阻塞：不要每 tick 都重新记账，否则 attempts 会虚增
			if (task.state === "blocked" && task.blocker?.kind === verdict.kind) continue;
			const blocker = { kind: verdict.kind, question: verdict.question, since: nowMs };
			store.setState(task.name, "blocked", blocker);
			actions.push({ name: task.name, ...blocker });
			log(`[blocked] ${task.name} kind=${verdict.kind} ${verdict.question}`);
		}
		return actions;
	}
	return { tick };
}
