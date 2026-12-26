// 场景注册表。加新场景 = 加一个文件 + 这里加一行。
// 每个场景声明：id / trigger / requires / detail / review / decisions
//   trigger: "event"     —— 插件推上来的事件触发（如 round = 回合结束）
//   trigger: "deadline"  —— 事件武装的一次性截止时间触发（如工具卡住）
import toolStuck from "./tool-stuck.js";
import roundReview from "./round-review.js";

export const SCENARIOS = [toolStuck, roundReview];

export const byId = (id) => SCENARIOS.find((s) => s.id === id) || null;

/** 事件驱动的场景 */
export const eventScenarios = () => SCENARIOS.filter((s) => s.trigger === "event");

/** 截止时间驱动的场景 */
export const deadlineScenarios = () => SCENARIOS.filter((s) => s.trigger === "deadline");
