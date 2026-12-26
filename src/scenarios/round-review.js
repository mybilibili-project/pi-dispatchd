// 场景：回合结束，问监工要不要继续。
// 触发方式 = 事件（插件在 agent_settled 时上报 round）。
// 材料只有一样东西：目标 + agent 的最后一条消息。监工看这两样判断是否继续。
export default {
	id: "round-review",
	label: "回合结束，是否继续",
	trigger: "event",
	on: "round",
	requires: (t) => Boolean(t?.objective),
	subject: (t) => t.rounds || 1,
	detail: (t) => `第 ${t.rounds || 1} 回合结束，等监工判断是否继续`,
	review: (t) => {
		const text = String(t.lastText || "").trim();
		const lines = [`目标: ${t.objective}`, `回合: 第 ${t.rounds || 1} 回合`, "", "agent 最后一条消息:"];
		for (const line of text.split("\n")) lines.push(`  ${line}`);
		return lines;
	},
	decisions: ["continue", "done", "abort"],
};
