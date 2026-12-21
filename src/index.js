#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Store } from "./store.js";
import { createRouter } from "./router.js";
import { createServer } from "./server.js";
import { CommandQueue } from "./commands.js";
import { buildReview } from "./supervisor.js";
import { DATA_DIR, HOST, PORT, TICK_MS, HUNG_MS, SELF_URL } from "./config.js";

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
	const router = createRouter(store, { hungMs: HUNG_MS });

	await new Promise((resolve) => server.listen(PORT, HOST, resolve));
	console.log(`pi-dispatchd 监听 http://${HOST}:${PORT}`);
	console.log(`台账 ${store.file}  工具卡住阈值=${fmtDur(HUNG_MS)} tick=${TICK_MS}ms`);
	console.log(store.listManaged().length ? `纳入管理: ${store.listManaged().join(", ")}` : "纳入管理: 全部");
	console.log("只记账，不动手。杀不杀由监工用 `pi-dispatchd abort <name>` 决定。");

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
	printTable(store.list());
} else if (cmd === "blocked") {
	printTable(store.list().filter((t) => t.state === "blocked"));
} else if (cmd === "list") {
	console.log(JSON.stringify(store.list(), null, 2));
} else if (cmd === "show") {
	const t = store.get(args[0]);
	if (!t) {
		console.error(`没有 ${args[0]}`);
		process.exit(1);
	}
	console.log(JSON.stringify(t, null, 2));
} else if (cmd === "review") {
	const t = store.get(args[0]);
	if (!t) {
		console.error(`没有 ${args[0]}`);
		process.exit(1);
	}
	console.log(buildReview(t));
} else if (cmd === "abort") {
	const name = args[0];
	if (!name) {
		console.error("用法: pi-dispatchd abort <name>");
		process.exit(1);
	}
	console.log(JSON.stringify(await daemonPost(`/api/tasks/${encodeURIComponent(name)}/abort`, {})));
} else if (cmd === "keep" || cmd === "notify") {
	const [name, ...rest] = args;
	if (!name) {
		console.error(`用法: pi-dispatchd ${cmd} <name> "原因"`);
		process.exit(1);
	}
	console.log(
		JSON.stringify(
			await daemonPost(`/api/tasks/${encodeURIComponent(name)}/judge`, { decision: cmd, reason: rest.join(" ") }),
		),
	);
} else if (cmd === "manage" || cmd === "unmanage") {
	const name = args[0];
	if (!name) {
		console.error(`用法: pi-dispatchd ${cmd} <name>`);
		process.exit(1);
	}
	let out;
	try {
		out = await daemonPost("/api/managed", { name, on: cmd === "manage" });
	} catch {
		// 调度台没起：直接写文件，下次启动生效
		if (cmd === "manage") store.manage(name);
		else store.unmanage(name);
		out = { json: { ok: true, names: store.listManaged() } };
	}
	console.log(JSON.stringify(out.json));
} else if (cmd === "managed") {
	let names;
	try {
		const res = await fetch(`${SELF_URL.replace(/\/+$/, "")}/api/managed`);
		names = (await res.json()).names;
	} catch {
		names = store.listManaged();
	}
	console.log(names.length ? names.join("\n") : "(未设置白名单：全部纳入管理)");
} else if (cmd === "watch") {
	const cursorFile = path.join(DATA_DIR, "watch-cursor");
	let since = 0;
	try {
		since = Number(fs.readFileSync(cursorFile, "utf8").trim() || 0);
	} catch {
		since = 0;
	}
	const wait = Math.min(Math.max(Number(args[0] || 20), 0), 300);

	let anomalies = [];
	try {
		const res = await fetch(`${SELF_URL.replace(/\/+$/, "")}/api/anomalies?since=${since}&wait=${wait}`);
		anomalies = (await res.json()).anomalies || [];
	} catch (e) {
		console.error(`调度台没起（${SELF_URL}）：${e?.message || e}`);
		process.exit(2);
	}

	if (!anomalies.length) {
		console.log(`(无新异常，等了 ${wait}s)`);
	} else {
		for (const a of anomalies) {
			console.log(`\n━━━ 异常 #${a.seq}  ${a.name}  ${a.kind} ━━━`);
			const t = store.get(a.name);
			console.log(t ? buildReview(t) : JSON.stringify(a, null, 2));
		}
		fs.writeFileSync(cursorFile, String(anomalies[anomalies.length - 1].seq));
	}
} else if (cmd === "tick") {
	const router = createRouter(store, { hungMs: HUNG_MS });
	const actions = router.tick();
	if (!actions.length) console.log("没有需要处理的任务。");
} else {
	console.log(
		"用法: pi-dispatchd <serve|status|blocked|watch [秒]|managed|manage <name>|unmanage <name>|list|show <name>|review <name>|abort <name>|keep <name> \"原因\"|notify <name> \"原因\"|tick>",
	);
	process.exit(1);
}
