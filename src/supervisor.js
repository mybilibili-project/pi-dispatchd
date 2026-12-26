// 给监工看的材料。调度台只提供事实，不给结论。
// 故意不给 sessionFile：监工只回答「继续还是中止」，不需要也不应该去读别人的会话。
import { byId } from "./scenarios/index.js";

export function buildReview(task, { now = Date.now() } = {}) {
	const blocks = task.blocks || [];
	const blockedSecs = task.blocker?.since ? Math.round((now - task.blocker.since) / 1000) : 0;
	const scenario = task.blocker?.kind ? byId(task.blocker.kind) : null;
	const decisions = scenario?.decisions || ["abort", "keep"];

	const lines = [
		`会话: ${task.name}`,
		`cwd: ${task.cwd || "-"}`,
		`状态: ${task.state}`,
		`场景: ${scenario ? scenario.label : task.blocker?.kind || "-"}  ${task.blocker?.detail || ""}`,
		`已阻塞: ${blockedSecs}s`,
		`历史: ${blocks.length} 次`,
		task.judged ? `上次判断: ${task.judged.decision} —— ${task.judged.reason || ""}` : "上次判断: 无",
	];

	if (scenario?.review) lines.push("", ...scenario.review(task));

	lines.push("", "你可以：");
	if (decisions.includes("continue")) lines.push(`  pi-supervisor continue ${task.name} "下一步做什么"`);
	if (decisions.includes("done")) lines.push(`  pi-supervisor done ${task.name}`);
	if (decisions.includes("abort")) lines.push(`  pi-supervisor abort ${task.name}`);
	if (decisions.includes("keep")) lines.push(`  pi-supervisor keep ${task.name} "原因"`);

	return lines.join("\n");
}
