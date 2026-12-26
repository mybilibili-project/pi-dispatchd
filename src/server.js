import http from "node:http";
import { ingest } from "./ingest.js";
import { CommandQueue } from "./commands.js";

const json = (res, status, obj) => {
	res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	res.end(JSON.stringify(obj));
};

const readBody = (req, limit = 1_000_000) =>
	new Promise((resolve, reject) => {
		let size = 0;
		let tooLarge = false;
		const chunks = [];
		req.on("data", (c) => {
			size += c.length;
			if (size > limit) {
				// 丢掉已收的，剩下的照收不存；等对方发完再回 413。
				// 直接 destroy 会让客户端只看到 ECONNRESET。
				tooLarge = true;
				chunks.length = 0;
				return;
			}
			if (!tooLarge) chunks.push(c);
		});
		req.on("end", () => {
			if (tooLarge) reject(Object.assign(new Error("body too large"), { status: 413 }));
			else resolve(Buffer.concat(chunks).toString("utf8"));
		});
		req.on("error", reject);
	});

export function createServer({
	store,
	log = console.error,
	commands = new CommandQueue(),
	router = null,
	deadlines = null,
} = {}) {
	/** 异常流水（内存，重启清空）。只给监工读，不推给任何人。 */
	const anomalies = [];
	store.on("anomaly", (a) => {
		anomalies.push(a);
		if (anomalies.length > 500) anomalies.shift();
	});

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url, "http://localhost");
		const p = url.pathname;

		if (req.method === "GET" && p === "/healthz") {
			return json(res, 200, { ok: true, tasks: store.list().length });
		}

		// pi 扩展上报（只读：只写台账，不回传任何指令）
		if (req.method === "POST" && p === "/api/report") {
			try {
				const body = JSON.parse(await readBody(req));
				const task = ingest(store, body);
				// 工具开始 → 武装一个一次性截止时间；工具结束 → 取消。不轮询。
				if (body.event === "tool_start") deadlines?.arm(task.name);
				if (body.event === "tool_end" || body.event === "bye") deadlines?.disarm(task.name);
				// 事件驱动的场景（如 round = 回合结束）立刻判一次
				router?.onEvent(task, body.event);
				return json(res, 200, { ok: true, task: { name: task.name, state: task.state } });
			} catch (e) {
				log("[report] " + (e?.message || e));
				return json(res, e?.status || 400, { ok: false, error: String(e?.message || e) });
			}
		}

		// 监工长轮询：取走待处理的问题（claim-on-return，内存队列，不落盘）。
		// peek=1 只看不取，用于调试。
		if (req.method === "GET" && p === "/api/anomalies") {
			const wait = Math.min(Math.max(Number(url.searchParams.get("wait") || 0), 0), 300);
			const peek = url.searchParams.get("peek") === "1";
			const take = () => (peek ? anomalies.slice() : anomalies.splice(0, anomalies.length));

			const existing = take();
			if (existing.length || wait === 0) return json(res, 200, { anomalies: existing });

			const list = await new Promise((resolve) => {
				const timer = setTimeout(() => {
					store.off("anomaly", onAnomaly);
					resolve([]);
				}, wait * 1000);
				const onAnomaly = () => {
					clearTimeout(timer);
					store.off("anomaly", onAnomaly);
					resolve(take());
				};
				store.on("anomaly", onAnomaly);
				req.on("close", () => {
					clearTimeout(timer);
					store.off("anomaly", onAnomaly);
				});
			});
			return json(res, 200, { anomalies: list });
		}

		// 扩展取命令（目前只有 abort）
		if (req.method === "GET" && p === "/api/commands") {
			const name = url.searchParams.get("name") || "";
			return json(res, 200, { commands: commands.drain(name) });
		}

		// 中止：只有人 / 监工通过 CLI 才会打到这里
		if (req.method === "POST" && /^\/api\/tasks\/[^/]+\/abort$/.test(p)) {
			const name = decodeURIComponent(p.split("/")[3]);
			if (!store.get(name)) return json(res, 404, { ok: false, error: "not found" });
			let body = {};
			try {
				body = JSON.parse(await readBody(req));
			} catch {
				body = {};
			}
			const queued = commands.push(name, { action: "abort" });
			// 和其它处置一样记一笔：谁、什么时候、为什么决定中止
			store.setJudged(name, { decision: "abort", reason: String(body.reason || ""), at: Date.now(), by: "supervisor" });
			return json(res, 200, { ok: true, queued, decision: "abort" });
		}

		// 监工判断：keep（放过工具卡住）/ continue（让模型继续干）/ done（确认目标完成）
		if (req.method === "POST" && /^\/api\/tasks\/[^/]+\/(judge|continue|done)$/.test(p)) {
			const [, , , name, action] = p.split("/");
			if (!store.get(name)) return json(res, 404, { ok: false, error: "not found" });
			let body = {};
			try {
				body = JSON.parse(await readBody(req));
			} catch {
				body = {};
			}

			if (action === "continue") {
				const text = String(body.text || body.reason || "继续。").trim() || "继续。";
				commands.push(name, { action: "continue", text });
				store.setJudged(name, { decision: "continue", reason: text, at: Date.now(), by: "supervisor" });
				return json(res, 200, { ok: true, name, decision: "continue" });
			}

			if (action === "done") {
				commands.push(name, { action: "done" });
				store.setJudged(name, { decision: "done", reason: String(body.reason || ""), at: Date.now(), by: "supervisor" });
				store.setState(name, "idle", null);
				return json(res, 200, { ok: true, name, decision: "done" });
			}

			const decision = String(body.decision || "keep");
			if (decision !== "keep") {
				return json(res, 400, { ok: false, error: "decision must be keep (continue / done / abort 用各自端点)" });
			}
			store.setJudged(name, { decision, reason: String(body.reason || ""), at: Date.now(), by: "supervisor" });
			store.setState(name, "running", null);
			return json(res, 200, { ok: true, name, decision });
		}

		if (req.method === "GET" && p === "/api/tasks") {
			return json(res, 200, { tasks: store.list() });
		}

		if (req.method === "GET" && p.startsWith("/api/tasks/")) {
			const name = decodeURIComponent(p.slice("/api/tasks/".length));
			const t = store.get(name);
			return t ? json(res, 200, t) : json(res, 404, { ok: false, error: "not found" });
		}

		json(res, 404, { ok: false, error: "not found" });
	});

	server.commands = commands;
	return server;
}
