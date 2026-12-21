// 调度循环：只读台账，不碰 agent。
// 三段式：确定性检测 → 交给监工判断 → 累计怀疑升级。
import {
	HUNG_MS,
	STALE_MS,
	NUDGE_MS,
	AUTO_ABORT,
	SUPERVISOR,
	ESCALATE_AFTER,
	JUDGE_TIMEOUT_MS,
	BLOCK_WINDOW_MS,
} from "./config.js";
import { buildReviewRequest, shouldAskSupervisor } from "./supervisor.js";

/**
 * 纯判定：给定任务与阈值，返回应该改成什么。不改返回 null。
 */
export function classify(task, nowMs, { hungMs = HUNG_MS, staleMs = STALE_MS } = {}) {
	if (!task) return null;
	if (task.state === "done" || task.state === "failed") return null;
	// 侧车适配器没有事件源，看不到内部状态，不判 stuck
	if (task.external) return null;

	// 工具在飞且超时 → hung。这是最恶劣的一种：没有任何事件会告诉你它卡了。
	if (task.tool && Number.isFinite(task.tool.startedAt) && nowMs - task.tool.startedAt > hungMs) {
		const secs = Math.round((nowMs - task.tool.startedAt) / 1000);
		return { kind: "hung", question: `工具 ${task.tool.name} 已运行 ${secs}s 无返回` };
	}

	// 整轮长时间无事件 → stuck
	if (task.state === "running" && nowMs - task.updatedAt > staleMs) {
		const secs = Math.round((nowMs - task.updatedAt) / 1000);
		return { kind: "stuck", question: `${secs}s 无进展` };
	}

	return null;
}

export const NUDGE_BODY = [
	"你上一轮结束时没有给出 RESULT。",
	"补一行机器可读的结论，不要解释：",
	"RESULT: DONE",
	'RESULT: BLOCKED kind=human_decision q="需要我决定什么"',
].join("\n");

export function createRouter(store, options = {}) {
	const {
		hungMs = HUNG_MS,
		staleMs = STALE_MS,
		nudgeMs = NUDGE_MS,
		autoAbort = AUTO_ABORT,
		supervisor = SUPERVISOR,
		escalateAfter = ESCALATE_AFTER,
		judgeTimeoutMs = JUDGE_TIMEOUT_MS,
		blockWindowMs = BLOCK_WINDOW_MS,
		onAction = () => {},
		log = console.log,
	} = options;

	function doAbort(task, nowMs, actions, why) {
		if (!autoAbort) return;
		if (task.abortedAt) return;
		onAction({ name: task.name, action: "abort" });
		store.upsert(task.name, { abortedAt: nowMs });
		actions.push({ name: task.name, kind: "abort", why });
		log(`[abort] ${task.name} hung（${why}），已下发 abort`);
	}

	function maybeNudge(task, nowMs, actions) {
		if (task.blocker?.kind !== "semantic") return;
		if (task.nudgedAt) return;
		if (nowMs - (task.blocker.since || 0) < nudgeMs) return;
		onAction({ name: task.name, action: "nudge", body: NUDGE_BODY });
		store.upsert(task.name, { nudgedAt: nowMs });
		actions.push({ name: task.name, kind: "nudge" });
		log(`[nudge] ${task.name} semantic 阻塞超过 ${Math.round(nudgeMs / 1000)}s`);
	}

	function askSupervisor(task, nowMs, actions) {
		onAction({
			name: task.name,
			action: "review",
			supervisor,
			body: buildReviewRequest(task, { escalateAfter, windowMs: blockWindowMs, now: nowMs }),
		});
		store.setJudging(task.name, nowMs);
		actions.push({ name: task.name, kind: "review" });
		log(`[review] ${task.name} → 监工 ${supervisor}`);
	}

	function tick(nowMs = Date.now()) {
		const actions = [];
		for (const task of store.list()) {
			const verdict = classify(task, nowMs, { hungMs, staleMs });
			let t = task;

			if (verdict) {
				const same = task.state === "blocked" && task.blocker?.kind === verdict.kind;
				if (!same) {
					// 同一类阻塞：不重复记账，避免 attempts 虚增
					store.setState(task.name, "blocked", { kind: verdict.kind, question: verdict.question, since: nowMs });
					store.addBlock(task.name, {
						at: nowMs,
						kind: verdict.kind,
						tool: task.tool?.name || "",
						question: verdict.question,
					});
					actions.push({ name: task.name, ...verdict });
					log(`[blocked] ${task.name} kind=${verdict.kind} ${verdict.question}`);
					t = store.get(task.name) || task;
				}
			}

			if (t.state !== "blocked" || !t.blocker) continue;

			if (t.blocker.kind === "semantic") {
				maybeNudge(t, nowMs, actions);
				continue;
			}
			if (t.blocker.kind !== "hung") continue;

			// 监工已经判过：只有 abort 才动手，keep/notify 就放过
			if (t.judged) {
				if (t.judged.decision === "abort") doAbort(t, nowMs, actions, "judge-abort");
				continue;
			}

			const ask = shouldAskSupervisor(t, { supervisor, escalateAfter, judgeTimeoutMs, now: nowMs });
			if (ask.ask) {
				askSupervisor(t, nowMs, actions);
				continue;
			}
			// 不问监工了：没配监工 / 反复阻塞 / 等太久没回
			doAbort(t, nowMs, actions, ask.reason);
		}
		return actions;
	}

	return { tick };
}
