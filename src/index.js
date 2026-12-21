#!/usr/bin/env node
import { Store } from "./store.js";
import { createRouter } from "./router.js";
import { createServer } from "./server.js";
import { CommandQueue } from "./commands.js";
import {
	DATA_DIR,
	HOST,
	PORT,
	TICK_MS,
	HUNG_MS,
	STALE_MS,
	NUDGE_MS,
	SUPERVISOR,
	ESCALATE_AFTER,
	JUDGE_TIMEOUT_MS,
	SELF_URL,
} from "./config.js";

const pad = (s, n) => String(s ?? "").padEnd(n).slice(0, n);

function fmtDur(ms) {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ${s % 60}s`;
	return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function printStatus(store) {
	const tasks = store.list();
	if (!tasks.length) {
		console.log("台账为空。等 agent 上报。");
		return;
	}
	const now = Date.now();
	console.log(pad("NAME", 18), pad("STATE", 9), pad("KIND", 9), pad("SINCE", 10), "CWD");
	for (const t of tasks) {
		const since = t.blocker ? fmtDur(now - t.blocker.since) : fmtDur(now - t.updatedAt);
		console.log(pad(t.name, 18), pad(t.state, 9), pad(t.blocker?.kind || "-", 9), pad(since, 10), t.cwd || "-");
	}
}

async function daemonPost(path, body) {
	const res = await fetch(SELF_URL.replace(/\/+$/, "") + path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body ?? {}),
	});
	return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function serve() {
	const store = new Store(DATA_DIR);
	const queue = new CommandQueue();
	const server = createServer({ store, commands: queue });
	const router = createRouter(store, {
		hungMs: HUNG_MS,
		staleMs: STALE_MS,
		nudgeMs: NUDGE_MS,
		supervisor: SUPERVISOR,
		escalateAfter: ESCALATE_AFTER,
		judgeTimeoutMs: JUDGE_TIMEOUT_MS,
		onAction: (a) => {
			// 审查请求发给监工；其余命令发给目标会话
			if (a.action === "review") queue.push(a.supervisor, { action: "nudge", body: a.body });
			else queue.push(a.name, { action: a.action, body: a.body });
		},
	});

	await new Promise((resolve) => server.listen(PORT, HOST, resolve));
	console.log(`agent-dispatchd 监听 http://${HOST}:${PORT}`);
	console.log(
		`台账 ${store.file}  hung=${fmtDur(HUNG_MS)} stale=${fmtDur(STALE_MS)} nudge=${fmtDur(NUDGE_MS)} tick=${TICK_MS}ms`,
	);
	console.log(SUPERVISOR ? `监工 ${SUPERVISOR}（第 ${ESCALATE_AFTER} 次直接中止）` : "监工 未配置（hung 直接 abort）");

	const timer = setInterval(() => {
		try {
			router.tick();
		} catch (e) {
			console.error("[router]", e);
		}
	}, TICK_MS);
	timer.unref?.();

	const shutdown = () => {
		clearInterval(timer);
		server.close(() => process.exit(0));
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

const [cmd = "status", ...args] = process.argv.slice(2);
const store = new Store(DATA_DIR);

if (cmd === "serve") {
	await serve();
} else if (cmd === "status") {
	printStatus(store);
} else if (cmd === "tasks") {
	console.log(JSON.stringify(store.list(), null, 2));
} else if (cmd === "task") {
	const t = store.get(args[0]);
	if (!t) {
		console.error(`没有 ${args[0]}`);
		process.exit(1);
	}
	console.log(JSON.stringify(t, null, 2));
} else if (cmd === "tick") {
	const router = createRouter(store, { hungMs: HUNG_MS, staleMs: STALE_MS, nudgeMs: NUDGE_MS });
	const actions = router.tick();
	if (!actions.length) console.log("没有需要处理的任务。");
} else if (cmd === "abort") {
	const name = args[0];
	if (!name) {
		console.error("用法: agent-dispatchd abort <name>");
		process.exit(1);
	}
	const r = await daemonPost(`/api/tasks/${encodeURIComponent(name)}/abort`, {});
	console.log(JSON.stringify(r.json));
} else if (cmd === "answer") {
	const [name, ...rest] = args;
	const text = rest.join(" ");
	if (!name || !text) {
		console.error("用法: agent-dispatchd answer <name> <文本>");
		process.exit(1);
	}
	const r = await daemonPost(`/api/tasks/${encodeURIComponent(name)}/answer`, { body: text });
	console.log(JSON.stringify(r.json));
} else {
	console.log("用法: agent-dispatchd <serve|status|tasks|task <name>|tick|abort <name>|answer <name> <文本>>");
	process.exit(1);
}
