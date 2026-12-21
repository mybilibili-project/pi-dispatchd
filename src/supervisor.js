// 监工协议：调度台把「可疑」交给一个专门的 pi 会话去判断，自己不拍板。
// 调度台只负责：发现 → 递材料 → 等结论 → 按结论执行。
export const DECISIONS = ["abort", "keep", "notify"];

/** 近期阻塞次数（用于累计怀疑） */
export function recentBlocks(task, { now = Date.now(), windowMs } = {}) {
	const blocks = task?.blocks || [];
	return windowMs ? blocks.filter((b) => now - (b.at || 0) <= windowMs) : blocks;
}

/**
 * 给监工的审查材料。监工是个 pi 会话，会自己读 sessionFile，所以这里只给线索，不给结论。
 */
export function buildReviewRequest(task, { escalateAfter = 2, windowMs = 3_600_000, now = Date.now() } = {}) {
	const blocks = task.blocks || [];
	const recent = recentBlocks(task, { now, windowMs });
	const judged = task.judged;
	const blockedSecs = task.blocker?.since ? Math.round((now - task.blocker.since) / 1000) : 0;

	return [
		"【调度台 · 审查请求】",
		`会话: ${task.name}`,
		`sessionFile: ${task.sessionFile || "(未知，可用 name 反查)"}`,
		`cwd: ${task.cwd || "-"}`,
		`当前阻塞: ${task.blocker?.kind || "-"} ${task.blocker?.question || ""}`,
		`已阻塞: ${blockedSecs}s`,
		`历史阻塞: ${blocks.length} 次；近 ${Math.round(windowMs / 60_000)} 分钟 ${recent.length} 次`,
		judged ? `上次判断: ${judged.decision} —— ${judged.reason || ""}` : "上次判断: 无",
		"",
		"请先读该会话文件最近若干条，判断它是「真的卡死」还是「长命令 / 正常推理 / 已明确说明」.",
		"然后选一个：abort（中止）/ keep（放过）/ notify（通知人但不中止）.",
		`回法：POST http://127.0.0.1:7788/api/review`,
		`{"name":"${task.name}","decision":"abort|keep|notify","reason":"一句话"}`,
		"",
		`注意：同一会话第 ${escalateAfter} 次阻塞时，调度台不再问你，直接中止。`,
	].join("\n");
}

/** 是否需要问监工（而不是直接处置） */
export function shouldAskSupervisor(task, { supervisor, escalateAfter = 2, judgeTimeoutMs = 60_000, now = Date.now() } = {}) {
	if (!supervisor) return { ask: false, reason: "no-supervisor" };
	if (task.name === supervisor) return { ask: false, reason: "self" };
	const blocks = task.blocks || [];
	if (blocks.length >= escalateAfter) return { ask: false, reason: "repeated" };
	if (task.judgingAt && now - task.judgingAt > judgeTimeoutMs) return { ask: false, reason: "judge-timeout" };
	if (task.judgingAt || task.judged) return { ask: false, reason: "already-judged" };
	return { ask: true, reason: "fresh" };
}
