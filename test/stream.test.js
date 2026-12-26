// stream.test.js —— 命令通道：一条常驻 SSE 连接，调度台主动推，不轮询。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootDaemon, get, post, sleep } from "./helpers/server.js";
import { cli } from "./helpers/cli.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(ROOT, "src", "index.js");

/** 开一条 SSE 连接，next() 取下一条带 data 的事件 */
async function openStream(base, name) {
	const ac = new AbortController();
	const res = await fetch(`${base}/api/stream?name=${encodeURIComponent(name)}`, {
		signal: ac.signal,
		headers: { accept: "text/event-stream" },
	});
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buf = "";

	async function next() {
		for (;;) {
			const cut = buf.indexOf("\n\n");
			if (cut >= 0) {
				const chunk = buf.slice(0, cut);
				buf = buf.slice(cut + 2);
				const data = chunk
					.split("\n")
					.filter((l) => l.startsWith("data:"))
					.map((l) => l.slice(5).trim())
					.join("\n");
				if (data) return JSON.parse(data);
				continue; // 注释行（: connected）跳过
			}
			const { value, done } = await reader.read();
			if (done) return null;
			buf += decoder.decode(value, { stream: true });
		}
	}

	return { res, next, close: () => ac.abort() };
}

/** 给一个「必须很快发生」的断言上闹钟 */
function within(ms, promise) {
	let timer;
	const timeout = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${ms}ms 内没等到（说明在轮询或没推送）`)), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

describe("命令通道（SSE 推送）", () => {
	test("不带 name → 400", async () => {
		const d = await bootDaemon();
		try {
			const r = await get(d.base, "/api/stream");
			assert.equal(r.status, 400);
		} finally {
			await d.close();
		}
	});

	test("连上之后下的令，立刻推下来（不是等下一个轮询周期）", async () => {
		const d = await bootDaemon();
		const s = await openStream(d.base, "pi-a");
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
			await post(d.base, "/api/tasks/pi-a/continue", { text: "下一步：跑 npm test" });

			const evt = await within(500, s.next());
			assert.deepEqual(
				evt.commands.map((c) => [c.action, c.text]),
				[["continue", "下一步：跑 npm test"]],
			);
		} finally {
			s.close();
			await d.close();
		}
	});

	test("离线期间下的令：连上时立刻补发，不丢", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
			// 没有连接时下令
			await post(d.base, "/api/tasks/pi-a/abort", { reason: "先杀掉" });

			const s = await openStream(d.base, "pi-a");
			try {
				const evt = await within(500, s.next());
				assert.equal(evt.commands[0].action, "abort");
			} finally {
				s.close();
			}
		} finally {
			await d.close();
		}
	});

	test("同一个会话多条连接：都收到（多开一个监工也不会漏）", async () => {
		const d = await bootDaemon();
		const a = await openStream(d.base, "pi-a");
		const b = await openStream(d.base, "pi-a");
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
			await post(d.base, "/api/tasks/pi-a/done", {});

			const [ea, eb] = await within(500, Promise.all([a.next(), b.next()]));
			assert.equal(ea.commands[0].action, "done");
			assert.equal(eb.commands[0].action, "done");
		} finally {
			a.close();
			b.close();
			await d.close();
		}
	});

	test("连接关掉后：命令留在队列里，不会报错", async () => {
		const d = await bootDaemon();
		const s = await openStream(d.base, "pi-a");
		await s.close();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
			await post(d.base, "/api/tasks/pi-a/continue", { text: "x" });
			await sleep(50);

			// 队列里还在，等下次连上再补发
			const { json } = await get(d.base, "/api/commands?name=pi-a");
			assert.equal(json.commands.length, 1);
		} finally {
			await d.close();
		}
	});
});

describe("监工的一次 watch 就是一次等待", () => {
	test("watch 不带参数：一直等，有异常就立刻返回", async () => {
		const d = await bootDaemon();
		const child = spawn(process.execPath, [CLI, "watch"], {
			env: { ...process.env, SUPERVISOR_URL: d.base },
			stdio: ["ignore", "pipe", "pipe"],
		});
		const out = [];
		child.stdout.on("data", (x) => out.push(String(x)));
		try {
			await sleep(300);
			assert.equal(child.exitCode, null, "没异常时应该一直挂着，不该空转返回");

			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "统一 seen" });
			await post(d.base, "/api/report", { name: "pi-a", event: "round", rounds: 1, text: "改完了" });

			const code = await within(2000, new Promise((r) => child.once("exit", r)));
			assert.equal(code, 0);
			assert.match(out.join(""), /round-review/);
			assert.match(out.join(""), /目标: 统一 seen/);
		} finally {
			if (child.exitCode === null) child.kill();
			await d.close();
		}
	});

	test("watch 0：立刻返回现状，不阻塞", async () => {
		const d = await bootDaemon();
		try {
			const t0 = Date.now();
			const r = await cli(["watch", "0"], { SUPERVISOR_URL: d.base });
			assert.equal(r.code, 0);
			assert.match(r.stdout, /无新问题/);
			assert.ok(Date.now() - t0 < 3000, "不该卡住");
		} finally {
			await d.close();
		}
	});
});
