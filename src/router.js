// 判定层：场景表驱动。只记账，不做任何处置。
// 场景见 src/scenarios/ —— 加场景不用改这里。
import { deadlineScenarios, eventScenarios } from "./scenarios/index.js";

export function createRouter(store, { log = console.log, now = Date.now } = {}) {
	/**
	 * 记一次问题。同一个场景 + 同一个主体（同一个工具调用 / 同一回合）只记一次，
	 * 否则每回合都会被上一次没处理完的 blocker 吃掉。
	 */
	function record(task, scenario) {
		const subject = scenario.subject ? String(scenario.subject(task) ?? "") : "";
		const key = `${scenario.id}:${subject}`;
		// 去重看独立字段：blocker 会被 ingest 的 settled / tool_end 清掉，
		// 但同一个回合/同一个工具的重复上报仍必须吞掉。
		if (task.lastAnomalyKey === key) return null;

		const at = now();
		const detail = scenario.detail(task);
		store.setState(task.name, "blocked", { kind: scenario.id, key, detail, since: at });
		store.upsert(task.name, { lastAnomalyKey: key });
		store.addBlock(task.name, { at, kind: scenario.id, detail });

		const anomaly = { seq: store.nextSeq(), name: task.name, scenario: scenario.id, kind: scenario.id, detail, at };
		store.emit("anomaly", anomaly);
		log(`[问题] #${anomaly.seq} ${task.name} ${scenario.id} ${detail}`);
		return anomaly;
	}

	/** 事件驱动：插件推上来一个事件（如 round = 回合结束） */
	function onEvent(task, eventName) {
		const actions = [];
		for (const scenario of eventScenarios()) {
			if (scenario.on !== eventName) continue;
			if (!scenario.requires(task)) continue;
			const anomaly = record(task, scenario);
			if (anomaly) actions.push(anomaly);
		}
		return actions;
	}

	/** 截止时间驱动：某个工具到点还没结束 */
	function onDeadline(name) {
		const task = store.get(name);
		if (!task) return null;
		for (const scenario of deadlineScenarios()) {
			if (!scenario.requires(task)) continue;
			return record(task, scenario);
		}
		return null;
	}

	return { onEvent, onDeadline };
}
