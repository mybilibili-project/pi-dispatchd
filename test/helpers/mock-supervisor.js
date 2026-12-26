// mock-supervisor.js —— 假监工：watch 取异常 → 按策略下令 → 回一句结论。
// 用它来验证「平台只记账 + 监工决定」这条链路真的能跑通。
import { get, post } from "./server.js";

async function apply(base, name, decision) {
	switch (decision.action) {
		case "abort":
			return post(base, `/api/tasks/${name}/abort`, {});
		case "continue":
			return post(base, `/api/tasks/${name}/continue`, { text: decision.text });
		case "done":
			return post(base, `/api/tasks/${name}/done`, { reason: decision.reason });
		case "keep":
			return post(base, `/api/tasks/${name}/judge`, { decision: "keep", reason: decision.reason });
		default:
			throw new Error(`未知处置: ${decision.action}`);
	}
}

/**
 * 一个监工。decide(anomaly, task) 返回 {action, text?, reason?}。
 * 返回的 log 就是监工干过的事，测试直接断言它。
 */
export function makeMockSupervisor(base, decide) {
	const log = [];

	return {
		log,
		/** 取一次问题队列并按策略处置；没有异常就什么都不做 */
		async tick() {
			const { json } = await get(base, "/api/anomalies?wait=0");
			const anomalies = json.anomalies || [];
			for (const a of anomalies) {
				const task = (await get(base, `/api/tasks/${encodeURIComponent(a.name)}`)).json;
				const decision = (await decide(a, task)) || { action: "keep", reason: "默认放过" };
				await apply(base, a.name, decision);
				log.push({
					seq: a.seq,
					name: a.name,
					scenario: a.scenario,
					action: decision.action,
					text: decision.text || "",
					reason: decision.reason || "",
				});
			}
			return log;
		},
	};
}
