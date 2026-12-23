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
		const chunks = [];
		req.on("data", (c) => {
			size += c.length;
			if (size > limit) {
				reject(new Error("body too large"));
				req.destroy();
				return;
			}
			chunks.push(c);
		});
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});

export function createServer({ store, log = console.error, commands = new CommandQueue(), onTick = null } = {}) {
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
				if (!task) return json(res, 200, { ok: true, skipped: "not-managed" });
				return json(res, 200, { ok: true, task: { name: task.name, state: task.state } });
			} catch (e) {
				log("[report] " + (e?.message || e));
				return json(res, 400, { ok: false, error: String(e?.message || e) });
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
			return json(res, 200, { ok: true, queued: commands.push(name, { action: "abort" }) });
		}

		// 监工判断：keep / notify（abort 走上一条）
		if (req.method === "POST" && /^\/api\/tasks\/[^/]+\/judge$/.test(p)) {
			const name = decodeURIComponent(p.split("/")[3]);
			if (!store.get(name)) return json(res, 404, { ok: false, error: "not found" });
			let body = {};
			try {
				body = JSON.parse(await readBody(req));
			} catch {
				body = {};
			}
			const decision = String(body.decision || "");
			if (!["keep", "notify"].includes(decision)) {
				return json(res, 400, { ok: false, error: "decision must be keep|notify (abort 用 /abort)" });
			}
			store.setJudged(name, { decision, reason: String(body.reason || ""), at: Date.now(), by: "supervisor" });
			return json(res, 200, { ok: true, name, decision });
		}

		if (req.method === "GET" && p === "/api/managed") {
			return json(res, 200, { names: store.listManaged() });
		}

		if (req.method === "POST" && p === "/api/managed") {
			let body = {};
			try {
				body = JSON.parse(await readBody(req));
			} catch {
				body = {};
			}
			const name = String(body.name || "").trim();
			if (!name) return json(res, 400, { ok: false, error: "name required" });
			const names = body.on === false ? store.unmanage(name) : store.manage(name);
			return json(res, 200, { ok: true, names });
		}

		// 手动跑一次判定（CLI tick）
		if (req.method === "POST" && p === "/api/tick") {
			if (!onTick) return json(res, 503, { ok: false, error: "tick unavailable" });
			try {
				return json(res, 200, { ok: true, actions: onTick() });
			} catch (e) {
				return json(res, 500, { ok: false, error: String(e?.message || e) });
			}
		}

		if (req.method === "GET" && p === "/api/tasks") {
			return json(res, 200, { tasks: store.list() });
		}

		if (req.method === "GET" && p.startsWith("/api/tasks/")) {
			const name = decodeURIComponent(p.slice("/api/tasks/".length));
			const t = store.get(name);
			return t ? json(res, 200, t) : json(res, 404, { ok: false, error: "not found" });
		}

		if (req.method === "GET" && p === "/api/events") {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
			});
			res.write("event: hello\ndata: {}\n\n");
			const onTask = (t) => res.write(`event: task\ndata: ${JSON.stringify(t)}\n\n`);
			store.on("task", onTask);
			const timer = setInterval(() => res.write(": ping\n\n"), 15000);
			req.on("close", () => {
				store.off("task", onTask);
				clearInterval(timer);
			});
			return;
		}

		json(res, 404, { ok: false, error: "not found" });
	});

	server.commands = commands;
	return server;
}
