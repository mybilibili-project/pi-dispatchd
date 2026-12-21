// 上报 → 台账。纯函数式，方便单测。
// 只记录事实，不判定"完成"或"偷懒"——那是监工的活。
export function ingest(store, report, nowMs = Date.now()) {
	const name = report?.name;
	if (!name) throw new Error("name required");
	// 没纳入管理的会话，一条都不记
	if (!store.isManaged(name)) return null;

	const patch = {};
	if (report.cwd) patch.cwd = report.cwd;
	if (report.agent) patch.agent = report.agent;
	if (report.sessionId) patch.sessionId = report.sessionId;
	if (report.sessionFile) patch.sessionFile = report.sessionFile;

	switch (report.event) {
		// 侧车型适配器（codex/opencode/dsh）只能投递、看不到内部事件。
		// 它们用 hello 注册自己：state=idle + external，调度台不对它们判 stuck。
		case "hello":
			patch.state = "idle";
			patch.external = true;
			break;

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
			// 一轮结束 = 空闲等人。是否"做完"调度台不知道，也不猜。
			patch.tool = null;
			patch.state = "idle";
			patch.blocker = null;
			patch.result = report.text ? String(report.text).slice(-400) : "";
			break;

		default:
			break;
	}

	return store.upsert(name, patch);
}
