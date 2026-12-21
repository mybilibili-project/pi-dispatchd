// 问题清单：一套标准定义，以后加新场景只往这里加一行。
// 每条问题都必须是「可复现的客观信号」，不是判断。
export const PROBLEMS = {
	"tool-stuck": {
		label: "工具卡住",
		detail: (t) => `工具 ${t.tool?.name || "?"} 已运行 ${Math.round((Date.now() - t.tool.startedAt) / 1000)}s 未结束`,
	},
};

export const PROBLEM_IDS = Object.keys(PROBLEMS);
export const isProblem = (kind) => Object.prototype.hasOwnProperty.call(PROBLEMS, kind);
