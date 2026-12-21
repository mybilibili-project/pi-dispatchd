// 调度循环：只读台账，只记账，不做任何处置。
// 问题清单见 src/problems.js —— 目前只有一种：工具卡住。
import { HUNG_MS } from "./config.js";
import { PROBLEMS } from "./problems.js";

/**
 * 纯判定：给定任务与阈值，返回 {kind, detail} 或 null。
 * 只有「工具开始后 HUNG_MS 没结束」这一种。
 */
export function classify(task, nowMs, { hungMs = HUNG_MS } = {}) {
	if (!task) return null;
	if (task.state === "done" || task.state === "failed") return null;
	if (!task.tool || !Number.isFinite(task.tool.startedAt)) return null;

	const elapsed = nowMs - task.tool.startedAt;
	if (elapsed <= hungMs) return null;

	const secs = Math.round(elapsed / 1000);
	return { kind: "tool-stuck", detail: PROBLEMS["tool-stuck"].detail(task) || `工具已运行 ${secs}s` };
}

export function createRouter(store, { hungMs = HUNG_MS, log = console.log } = {}) {
	function tick(nowMs = Date.now()) {
		const actions = [];
		for (const task of store.list()) {
			const verdict = classify(task, nowMs, { hungMs });
			if (!verdict) continue;

			// 同一个问题不重复记账
			const same = task.state === "blocked" && task.blocker?.kind === verdict.kind;
			if (same) continue;

			store.setState(task.name, "blocked", { kind: verdict.kind, detail: verdict.detail, since: nowMs });
			store.addBlock(task.name, { at: nowMs, kind: verdict.kind, tool: task.tool?.name || "", detail: verdict.detail });

			const anomaly = { seq: store.nextSeq(), name: task.name, kind: verdict.kind, detail: verdict.detail, at: nowMs };
			store.emit("anomaly", anomaly);
			actions.push(anomaly);
			log(`[问题] #${anomaly.seq} ${task.name} ${verdict.kind} ${verdict.detail}`);
		}
		return actions;
	}
	return { tick };
}
