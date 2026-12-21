#!/usr/bin/env node
// dispatchd -> OpenCode 侧车桥。
// 抄自 agentlink 的 plugins/opencode/agentlink-prompt.mjs：投递仍是本地 server 的
//   POST /api/session/{id}/prompt {"prompt":{"text":...},"delivery":"queue"|"steer"}
// （实测 opencode 1.19.5 没有 `api` 子命令，只能走 server HTTP API。）
//
// 用法:
//   DISPATCHD_NAME=oc-a OPENCODE_URL=http://127.0.0.1:4096 node plugins/opencode/dispatchd-prompt.mjs
// Env:
//   DISPATCHD_URL        默认 http://127.0.0.1:7788
//   DISPATCHD_NAME       你的名字 [必填]
//   OPENCODE_URL         opencode server 地址 [必填]
//   OPENCODE_SESSION_ID  可选: 显式会话 id
//   OPENCODE_CWD         可选: 选会话用的目录，默认 process.cwd()
//   OPENCODE_DELIVERY    可选: queue(默认) 或 steer
import http from "node:http";
import https from "node:https";
import { report, runAdapter } from "../lib/bridge.mjs";

const BASE = process.env.DISPATCHD_URL || "http://127.0.0.1:7788";
const NAME = (process.env.DISPATCHD_NAME || "").trim();
const OC = (process.env.OPENCODE_URL || "").replace(/\/+$/, "");
const SESSION_ID = (process.env.OPENCODE_SESSION_ID || "").trim();
const CWD = process.env.OPENCODE_CWD || process.cwd();
const DELIVERY = process.env.OPENCODE_DELIVERY === "steer" ? "steer" : "queue";
const RETRIES = Number(process.env.DISPATCHD_DELIVER_RETRIES ?? 3);
const RETRY_MS = Number(process.env.DISPATCHD_DELIVER_RETRY_MS ?? 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!NAME || !OC) {
	console.error("[dispatchd-opencode] DISPATCHD_NAME and OPENCODE_URL are required");
	process.exit(2);
}

function authHeader() {
	const user = process.env.OPENCODE_USERNAME || "opencode";
	const pass = process.env.OPENCODE_PASSWORD || "";
	if (!pass) return {};
	return { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` };
}

function request(url, { method = "GET", body, timeoutMs = 15000 } = {}) {
	return new Promise((resolve, reject) => {
		const u = new URL(url);
		const lib = u.protocol === "https:" ? https : http;
		const headers = { ...authHeader(), ...(body === undefined ? {} : { "content-type": "application/json" }) };
		const req = lib.request(
			{ hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80), path: u.pathname + u.search, method, headers },
			(res) => {
				const chunks = [];
				res.on("data", (c) => chunks.push(c));
				res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
			},
		);
		req.setTimeout(timeoutMs, () => req.destroy(new Error("opencode request timeout")));
		req.on("error", reject);
		if (body !== undefined) req.write(body);
		req.end();
	});
}

const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");

function pickSession(items) {
	const list = Array.isArray(items) ? items.filter((x) => x && x.id) : [];
	if (SESSION_ID) {
		const hit = list.find((x) => String(x.id) === SESSION_ID);
		if (hit) return hit;
		if (!list.length) return { id: SESSION_ID };
		throw new Error(`session ${SESSION_ID} not found in opencode server`);
	}
	const matches = list.filter((x) => norm(x.location?.directory) === norm(CWD));
	const pool = matches.length ? matches : list;
	let best = null;
	for (const x of pool) {
		const t = Number(x.time?.updated || x.time?.created || 0);
		if (!best || t > Number(best.time?.updated || best.time?.created || 0)) best = x;
	}
	if (!best) throw new Error("no opencode session found (set OPENCODE_SESSION_ID or OPENCODE_CWD)");
	return best;
}

async function resolveSession() {
	const res = await request(`${OC}/api/session?limit=200`);
	if (res.status !== 200) throw new Error(`GET /api/session -> ${res.status} ${res.text.slice(0, 200)}`);
	let payload;
	try {
		payload = JSON.parse(res.text);
	} catch {
		throw new Error("GET /api/session: bad json");
	}
	const items = payload?.data ?? payload?.sessions ?? [];
	return pickSession(items);
}

async function deliver(text) {
	const session = await resolveSession();
	const sessionId = String(session.id);
	const payload = JSON.stringify({ prompt: { text }, delivery: DELIVERY });
	let last = "";
	for (let attempt = 1; attempt <= Math.max(1, RETRIES); attempt++) {
		const res = await request(`${OC}/api/session/${encodeURIComponent(sessionId)}/prompt`, { method: "POST", body: payload });
		if (res.status === 200) {
			console.error(`[dispatchd-opencode] prompted -> session ${sessionId} (${DELIVERY})`);
			return;
		}
		last = `status=${res.status} ${res.text.slice(0, 300)}`;
		if (attempt < RETRIES) await sleep(RETRY_MS);
	}
	throw new Error(`POST /api/session/prompt failed: ${last}`);
}

await report(BASE, NAME, { event: "hello", agent: "opencode", cwd: CWD });

await runAdapter({
	base: BASE,
	name: NAME,
	log: (m) => console.error(`[dispatchd-opencode] ${m}`),
	onCommand: async (c) => {
		if (c.action !== "nudge" || !c.body) return;
		await deliver(String(c.body));
	},
});
