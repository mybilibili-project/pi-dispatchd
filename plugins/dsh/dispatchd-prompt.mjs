#!/usr/bin/env node
// dispatchd -> DSH (DeepSeek Harness) 侧车桥。
// 抄自 agentlink 的 plugins/dsh/agentlink-prompt.mjs：认证与投递机制完全保留
//   GET /connect?token=... 302 Set-Cookie → POST /api/session/list → POST /api/session/prompt
//   {requestId, sessionId, mode:"steer"|"queue", content:[{type:"text",text}]}
// 区别：这里是「调度台有命令 → 桥取走 → 投进 DSH 会话」。
//
// Env:
//   DISPATCHD_URL     默认 http://127.0.0.1:7788
//   DISPATCHD_NAME    你的名字 [必填]
//   DSH_RPC_URL       DSH web host 地址 [必填]
//   DSH_TOKEN         launch token；或 DSH_TOKEN_FILE
//   DSH_COOKIE        可选: 已有 Cookie 头
//   DSH_SESSION_ID    可选: 显式会话 id
//   DSH_CWD           可选: 选会话用的 cwd，默认 process.cwd()
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import { report, runAdapter } from "../lib/bridge.mjs";

const BASE = process.env.DISPATCHD_URL || "http://127.0.0.1:7788";
const NAME = (process.env.DISPATCHD_NAME || "").trim();
const RPC_URL = (process.env.DSH_RPC_URL || "").replace(/\/+$/, "");
const SESSION_ID = (process.env.DSH_SESSION_ID || "").trim();
const CWD = process.env.DSH_CWD || process.cwd();
const RETRIES = Number(process.env.DISPATCHD_DELIVER_RETRIES ?? 3);
const RETRY_MS = Number(process.env.DISPATCHD_DELIVER_RETRY_MS ?? 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!NAME || !RPC_URL) {
	console.error("[dispatchd-dsh] DISPATCHD_NAME and DSH_RPC_URL are required");
	process.exit(2);
}

function httpReq(url, { method = "GET", headers = {}, body, timeoutMs = 10000 } = {}) {
	return new Promise((resolve, reject) => {
		const u = new URL(url);
		const lib = u.protocol === "https:" ? https : http;
		const req = lib.request(
			{ hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80), path: u.pathname + u.search, method, headers },
			(res) => {
				const chunks = [];
				res.on("data", (c) => chunks.push(c));
				res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
			},
		);
		req.setTimeout(timeoutMs, () => req.destroy(new Error("dsh rpc timeout")));
		req.on("error", reject);
		if (body !== undefined) req.write(body);
		req.end();
	});
}

function readToken() {
	if (process.env.DSH_TOKEN) return process.env.DSH_TOKEN.trim();
	if (process.env.DSH_TOKEN_FILE) {
		try {
			return fs.readFileSync(process.env.DSH_TOKEN_FILE, "utf8").trim();
		} catch {
			/* fallthrough */
		}
	}
	return "";
}

let cookie = (process.env.DSH_COOKIE || "").trim();

async function ensureCookie(force = false) {
	if (cookie && !force) return cookie;
	const token = readToken();
	if (!token) throw new Error("missing DSH_TOKEN / DSH_TOKEN_FILE (or DSH_COOKIE)");
	const res = await httpReq(`${RPC_URL}/connect?token=${encodeURIComponent(token)}&interactions=none`, { method: "GET" });
	if (res.status !== 302) throw new Error(`DSH /connect expected 302, got ${res.status}`);
	const raw = String(res.headers["set-cookie"] || (Array.isArray(res.headers["set-cookie"]) ? res.headers["set-cookie"][0] : ""));
	const pair = raw.split(";")[0].trim();
	if (!pair || !pair.includes("=")) throw new Error("DSH /connect did not set a cookie");
	cookie = pair;
	return cookie;
}

async function callRpc(method, args, rpcId) {
	const envelope = JSON.stringify({ type: "client-request", rpcId, method, payload: { args } });
	for (let attempt = 1; attempt <= 2; attempt++) {
		const c = await ensureCookie(attempt > 1);
		const res = await httpReq(`${RPC_URL}/api/${method}`, {
			method: "POST",
			headers: { "content-type": "application/json", Cookie: c },
			body: envelope,
		});
		if (res.status === 200) {
			let payload;
			try {
				payload = JSON.parse(res.text);
			} catch {
				throw new Error(`${method}: bad json from DSH`);
			}
			const result = payload?.result || {};
			if (result.ok === false) throw new Error(String(result?.error?.message || `${method} failed`));
			return result.value;
		}
		if ((res.status === 401 || res.status === 403) && attempt === 1) continue;
		throw new Error(`${method} expected 200, got ${res.status}`);
	}
	throw new Error(`${method} unauthorized`);
}

function pickSession(items) {
	const list = Array.isArray(items) ? items.filter((x) => x && !x.blank) : [];
	if (SESSION_ID) return list.find((x) => String(x.sessionId) === SESSION_ID) || { sessionId: SESSION_ID };
	const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
	const matches = list.filter((x) => norm(x.cwd) === norm(CWD));
	const pool = matches.length ? matches : list;
	let best = null;
	for (const x of pool) if (!best || Number(x.updatedAt || 0) > Number(best.updatedAt || 0)) best = x;
	if (!best) throw new Error("no matching DSH session (set DSH_SESSION_ID or DSH_CWD)");
	return best;
}

async function deliver(text) {
	const value = await callRpc("session/list", { _request: {} }, `dispatchd-list-${Date.now()}`);
	const items = value?.items || value?.sessions || [];
	const session = pickSession(items);
	const sessionId = String(session.sessionId || SESSION_ID);
	const mode = session.running ? "steer" : "queue";
	const request = {
		requestId: `dispatchd-${Date.now().toString(36)}`,
		sessionId,
		mode,
		content: [{ type: "text", text }],
	};
	for (let attempt = 1; attempt <= Math.max(1, RETRIES); attempt++) {
		try {
			await callRpc("session/prompt", { request }, `dispatchd-prompt-${attempt}`);
			console.error(`[dispatchd-dsh] prompted -> ${sessionId} (${mode})`);
			return;
		} catch (e) {
			if (attempt >= RETRIES) throw new Error(`session/prompt failed: ${e.message}`);
			await sleep(RETRY_MS);
		}
	}
}

await report(BASE, NAME, { event: "hello", agent: "dsh", cwd: CWD });

await runAdapter({
	base: BASE,
	name: NAME,
	log: (m) => console.error(`[dispatchd-dsh] ${m}`),
	onCommand: async (c) => {
		if (c.action !== "nudge" || !c.body) return;
		await deliver(String(c.body));
	},
});
