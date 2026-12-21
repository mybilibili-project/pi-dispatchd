#!/usr/bin/env node
// dispatchd -> Codex 侧车桥。
// 抄自 agentlink 的 plugins/codex/agentlink-queue.mjs：投递仍是 `codex queue --thread --message`。
// 区别：这里是「调度台有命令 → 桥取走 → 投进 Codex 原生队列」。
//
// 用法:
//   DISPATCHD_NAME=codex-dev CODEX_THREAD=<线程 UUID 或名字> node plugins/codex/dispatchd-queue.mjs
// Env:
//   DISPATCHD_URL    默认 http://127.0.0.1:7788
//   DISPATCHD_NAME   你的名字 [必填]
//   CODEX_THREAD     Codex 会话 id/名字 [必填]
//   DISPATCHD_POLL_MS  轮询间隔，默认 3000
//   CODEX_BIN        codex 可执行文件，默认 codex
import { report, runAdapter, runCommand } from "../lib/bridge.mjs";

const BASE = process.env.DISPATCHD_URL || "http://127.0.0.1:7788";
const NAME = (process.env.DISPATCHD_NAME || "").trim();
const THREAD = (process.env.CODEX_THREAD || "").trim();
const CODEX_BIN = process.env.CODEX_BIN || "codex";
const RETRIES = Number(process.env.DISPATCHD_DELIVER_RETRIES ?? 3);
const RETRY_MS = Number(process.env.DISPATCHD_DELIVER_RETRY_MS ?? 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!NAME || !THREAD) {
	console.error("[dispatchd-codex] DISPATCHD_NAME and CODEX_THREAD are required");
	process.exit(2);
}

async function deliver(body) {
	let last = "";
	for (let attempt = 1; attempt <= Math.max(1, RETRIES); attempt++) {
		const r = await runCommand(CODEX_BIN, ["queue", "--thread", THREAD, "--message", body], { timeoutMs: 15000 });
		if (r.code === 0) {
			console.error(`[dispatchd-codex] queued -> thread ${THREAD}`);
			return;
		}
		last = `exit=${r.code} ${r.timedOut ? "timeout " : ""}${(r.stderr || r.stdout || r.error?.message || "").trim().slice(0, 300)}`;
		if (attempt < RETRIES) await sleep(RETRY_MS);
	}
	throw new Error(`codex queue failed: ${last}`);
}

await report(BASE, NAME, { event: "hello", agent: "codex", cwd: process.cwd() });

await runAdapter({
	base: BASE,
	name: NAME,
	log: (m) => console.error(`[dispatchd-codex] ${m}`),
	onCommand: async (c) => {
		if (c.action !== "nudge" || !c.body) return;
		await deliver(String(c.body));
	},
});
