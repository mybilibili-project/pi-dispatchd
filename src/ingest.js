// 上报 → 台账。纯函数式，方便单测。
// 契约：agent 每轮结束必须给出 RESULT: DONE / BLOCKED / PROGRESS；
// 没给就是 semantic 阻塞（治懒）。
export const RESULT_RE = /RESULT:\s*(DONE|BLOCKED|PROGRESS)\b([^\n]*)/i;

export function parseResult(text) {
	const m = RESULT_RE.exec(text || "");
	if (!m) return null;
	const rest = m[2] || "";
	const q =
		/q=["']([^"']+)["']/.exec(rest)?.[1] ||
		/q=(\S+)/.exec(rest)?.[1] ||
		"";
	return { kind: m[1].toUpperCase(), question: q };
}

export function ingest(store, report, nowMs = Date.now()) {
	const name = report?.name;
	if (!name) throw new Error("name required");
	const patch = {};
	if (report.cwd) patch.cwd = report.cwd;
	if (report.agent) patch.agent = report.agent;
	if (report.sessionId) patch.sessionId = report.sessionId;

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

		case "tool_end":
			patch.tool = null;
			break;

		case "ui_prompt_start":
			patch.state = "blocked";
			patch.blocker = { kind: "human", question: report.title || report.question || "", since: nowMs };
			break;

		case "ui_prompt_end":
			patch.state = "running";
			patch.blocker = null;
			break;

		case "settled": {
			const r = parseResult(report.text);
			patch.tool = null;
			patch.result = report.text ? String(report.text).slice(-400) : "";
			if (!r) {
				patch.state = "blocked";
				patch.blocker = { kind: "semantic", question: "结束时没有给出 RESULT", since: nowMs };
			} else if (r.kind === "DONE") {
				patch.state = "done";
				patch.blocker = null;
			} else if (r.kind === "BLOCKED") {
				patch.state = "blocked";
				patch.blocker = { kind: "semantic", question: r.question || "agent 自报阻塞", since: nowMs };
			} else {
				patch.state = "running";
				patch.blocker = null;
			}
			break;
		}

		default:
			break;
	}

	return store.upsert(name, patch);
}
