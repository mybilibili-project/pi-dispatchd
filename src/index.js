#!/usr/bin/env node
import { Store } from "./store.js";
import { createRouter } from "./router.js";
import { createServer } from "./server.js";
import { CommandQueue } from "./commands.js";
import { buildReview } from "./supervisor.js";
import { Settings } from "./settings.js";
import { HOST, PORT, TICK_MS, HUNG_MS, MANAGED, SELF_URL } from "./config.js";

const BASE = SELF_URL.replace(/\/+$/, "");
const pad = (s, n) => String(s ?? "").padEnd(n).slice(0, n);

function fmtDur(ms) {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ${s % 60}s`;
	return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function printTable(tasks) {
	if (!tasks.length) {
		console.log("没有需要看的会话。");
		return;
	}
	const now = Date.now();
	console.log(pad("NAME", 18), pad("STATE", 9), pad("KIND", 9), pad("SINCE", 10), pad("BLOCKS", 7), "CWD");
	for (const t of tasks) {
		const since = t.blocker ? fmtDur(now - t.blocker.since) : fmtDur(now - t.updatedAt);
		console.log(
			pad(t.name, 18),
			pad(t.state, 9),
			pad(t.blocker?.kind || "-", 9),
			pad(since, 10),
			pad((t.blocks || []).length, 7),
			t.cwd || "-",
		);
	}
}

// 台账在内存里，CLI 自己读不到——所有查询都走调度台 HTTP。
async function apiGet(p) {
	let res;
	try {
		res = await fetch(BASE + p);
	} catch (e) {
		console.error(`调度台没起（${BASE}）：${e?.message || e}`);
		process.exit(2);
	}
	const body = await res.json().catch(() => ({}));
	if (!res.ok) {
		console.error(body?.error || `HTTP ${res.status}`);
		process.exit(1);
	}
	return body;
}

async function apiPost(p, payload) {
	let res;
	try {
		res = await fetch(BASE + p, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(payload ?? {}),
		});
	} catch (e) {
		console.error(`调度台没起（${BASE}）：${e?.message || e}`);
		process.exit(2);
	}
	const body = await res.json().catch(() => ({}));
	if (!res.ok) {
		console.error(body?.error || `HTTP ${res.status}`);
		process.exit(1);
	}
	return body;
}

async function serve() {
	const settings = new Settings({ initialManaged: MANAGED });
	const store = new Store({ settings });
	const queue = new CommandQueue();
	const router = createRouter(store, { hungMs: HUNG_MS });
	const server = createServer({ store, commands: queue, onTick: () => router.tick() });

	await new Promise((resolve) => server.listen(PORT, HOST, resolve));
	console.log(`pi-supervisor 监听 http://${HOST}:${PORT}`);
	console.log(`台账：纯内存，不落盘  工具卡住阈值=${fmtDur(HUNG_MS)} tick=${TICK_MS}ms`);
	console.log(`配置：${settings.file}`);
	console.log(store.listManaged().length ? `纳入管理: ${store.listManaged().join(", ")}` : "纳入管理: 全部");
	console.log("只记账，不动手。杀不杀由监工用 `pi-supervisor abort <name>` 决定。");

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

if (cmd === "serve") {
	await serve();
} else if (cmd === "status") {
	printTable((await apiGet("/api/tasks")).tasks || []);
} else if (cmd === "blocked") {
	const tasks = ((await apiGet("/api/tasks")).tasks || []).filter((t) => t.state === "blocked");
	printTable(tasks);
} else if (cmd === "list") {
	console.log(JSON.stringify((await apiGet("/api/tasks")).tasks || [], null, 2));
} else if (cmd === "show") {
	const name = args[0];
	if (!name) {
		console.error("用法: pi-supervisor show <name>");
		process.exit(1);
	}
	console.log(JSON.stringify(await apiGet(`/api/tasks/${encodeURIComponent(name)}`), null, 2));
} else if (cmd === "review") {
	const name = args[0];
	if (!name) {
		console.error("用法: pi-supervisor review <name>");
		process.exit(1);
	}
	console.log(buildReview(await apiGet(`/api/tasks/${encodeURIComponent(name)}`)));
} else if (cmd === "abort") {
	const name = args[0];
	if (!name) {
		console.error("用法: pi-supervisor abort <name>");
		process.exit(1);
	}
	console.log(JSON.stringify(await apiPost(`/api/tasks/${encodeURIComponent(name)}/abort`)));
} else if (cmd === "keep" || cmd === "notify") {
	const [name, ...rest] = args;
	if (!name) {
		console.error(`用法: pi-supervisor ${cmd} <name> "原因"`);
		process.exit(1);
	}
	console.log(JSON.stringify(await apiPost(`/api/tasks/${encodeURIComponent(name)}/judge`, { decision: cmd, reason: rest.join(" ") })));
} else if (cmd === "manage" || cmd === "unmanage") {
	const name = args[0];
	if (!name) {
		console.error(`用法: pi-supervisor ${cmd} <name>`);
		process.exit(1);
	}
	console.log(JSON.stringify(await apiPost("/api/managed", { name, on: cmd === "manage" })));
} else if (cmd === "managed") {
	const names = (await apiGet("/api/managed")).names || [];
	console.log(names.length ? names.join("\n") : "(未设置白名单：全部纳入管理)");
} else if (cmd === "watch") {
	const wait = Math.min(Math.max(Number(args[0] || 20), 0), 300);
	const { anomalies = [] } = await apiGet(`/api/anomalies?wait=${wait}`);

	if (!anomalies.length) {
		console.log(`(无新问题，等了 ${wait}s)`);
	} else {
		for (const a of anomalies) {
			console.log(`\n━━━ 问题 #${a.seq}  ${a.name}  ${a.kind} ━━━`);
			let t = null;
			try {
				t = await apiGet(`/api/tasks/${encodeURIComponent(a.name)}`);
			} catch {
				t = null;
			}
			console.log(t ? buildReview(t) : JSON.stringify(a, null, 2));
		}
	}
} else if (cmd === "tick") {
	const { actions = [] } = await apiPost("/api/tick");
	if (!actions.length) console.log("没有需要处理的任务。");
} else {
	console.log(
		"用法: pi-supervisor <serve|status|blocked|watch [秒]|managed|manage <name>|unmanage <name>|list|show <name>|review <name>|abort <name>|keep <name> \"原因\"|notify <name> \"原因\"|tick>",
	);
	process.exit(1);
}
