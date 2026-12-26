// 场景：工具卡住。
// 触发方式 = 事件武装 deadline（tool_start 挂表，tool_end 取消），不轮询。
export default {
	id: "tool-stuck",
	label: "工具卡住",
	trigger: "deadline",
	requires: (t) => Boolean(t?.tool),
	subject: (t) => t.tool?.toolCallId || t.tool?.name,
	detail: (t) => {
		const secs = Math.round((Date.now() - (t.tool?.startedAt || Date.now())) / 1000);
		return `工具 ${t.tool?.name || "?"} 已运行 ${secs}s 未结束`;
	},
	review: (t) => {
		const secs = Math.round((Date.now() - (t.tool?.startedAt || Date.now())) / 1000);
		return [`工具: ${t.tool?.name || "?"}`, `已运行: ${secs}s`];
	},
	decisions: ["abort", "keep"],
};
