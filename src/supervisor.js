// 给监工看的材料。调度台只提供事实，不给结论。
export function buildReview(task, { now = Date.now() } = {}) {
	const blocks = task.blocks || [];
	const blockedSecs = task.blocker?.since ? Math.round((now - task.blocker.since) / 1000) : 0;
	return [
		`会话: ${task.name}`,
		`sessionFile: ${task.sessionFile || "(未知)"}`,
		`cwd: ${task.cwd || "-"}`,
		`状态: ${task.state}`,
		`问题: ${task.blocker?.kind || "-"}  ${task.blocker?.detail || ""}`,
		`已阻塞: ${blockedSecs}s`,
		`历史阻塞: ${blocks.length} 次`,
		blocks.length
			? `  最近: ${blocks.slice(-5).map((b) => `${b.detail || b.kind}@${new Date(b.at).toLocaleTimeString()}`).join("; ")}`
			: "",
		task.judged ? `上次判断: ${task.judged.decision} —— ${task.judged.reason || ""}` : "上次判断: 无",
		"",
		"你可以：",
		`  pi-supervisor abort ${task.name}        # 中止（杀进程树）`,
		`  pi-supervisor keep ${task.name} "原因"   # 放过`,
		`  pi-supervisor notify ${task.name} "原因" # 通知人但不中止`,
	]
		.filter(Boolean)
		.join("\n");
}
