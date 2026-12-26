// 上报 → 台账。纯函数式，方便单测。
// 只记录事实，不判定"完成"或"偷懒"——那是监工的活。
export function ingest(store, report, nowMs = Date.now()) {
	const name = report?.name;
	if (!name) throw new Error("name required");

	const patch = {};
	if (report.cwd) patch.cwd = report.cwd;
	if (report.agent) patch.agent = report.agent;
	if (report.sessionId) patch.sessionId = report.sessionId;
	if (report.sessionFile) patch.sessionFile = report.sessionFile;

	switch (report.event) {
		case "turn_start":
			patch.state = "running";
			patch.blocker = null;
			patch.tool = null;
			break;

		case "tool_start":
			patch.state = "running";
			patch.tool = { name: report.toolName || "?", toolCallId: report.toolCallId || "", startedAt: nowMs };
			break;

		case "tool_end": {
			patch.tool = null;
			// 工具回来了：这条工具卡死的去重键作废（下一次同类卡住要能重新报）
			if (String(store.get(name)?.lastAnomalyKey || "").startsWith("tool-stuck:")) patch.lastAnomalyKey = null;
			// 工具结束 = 卡死解除；否则会永远停在 blocked
			const cur = store.get(name);
			if (cur?.state === "blocked" && cur.blocker?.kind === "tool-stuck") {
				patch.state = "running";
				patch.blocker = null;
			}
			break;
		}

		case "ui_prompt_start":
			patch.state = "blocked";
			patch.blocker = { kind: "human", question: report.title || report.question || "", since: nowMs };
			break;

		case "ui_prompt_end":
			patch.state = "running";
			patch.blocker = null;
			break;

		case "settled":
			// 一个回合真正结束（模型停了，控制权交还）。是否“做完”调度台不知道，也不猜。
			patch.tool = null;
			patch.state = "idle";
			patch.blocker = null;
			patch.result = report.text ? String(report.text).slice(-400) : "";
			break;

		// 登记目标：目标只在监工台账里，模型侧不常驻
		case "register":
			patch.objective = String(report.objective || "");
			patch.rounds = 0;
			patch.lastAnomalyKey = null;
			patch.state = "idle";
			patch.blocker = null;
			break;

		// 会话退出：台账里标记一下，否则监工会对着已经关掉的会话下令
		case "bye":
			patch.state = "exited";
			patch.lastAnomalyKey = null;
			patch.tool = null;
			patch.blocker = null;
			patch.objective = null;
			break;

		case "release":
			patch.objective = null;
			patch.lastAnomalyKey = null;
			patch.state = "idle";
			patch.blocker = null;
			break;

		// 回合结束上报：给监工判断“是否继续”的材料
		case "round":
			if (report.objective) patch.objective = String(report.objective);
			patch.rounds = Number(report.rounds) || 1;
			patch.lastText = report.text ? String(report.text) : "";
			patch.tool = null;
			patch.state = "idle";
			// 故意不清 blocker：它的 key（场景 + 回合号）是用来吞掉重复上报的
			break;

		default:
			break;
	}

	return store.upsert(name, patch);
}
