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

export function createServer({ store, log = console.error, commands = new CommandQueue() } = {}) {
	const drain = (name) => commands.drain(name);

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url, "http://localhost");
		const p = url.pathname;

		if (req.method === "GET" && p === "/healthz") {
			return json(res, 200, { ok: true, tasks: store.list().length });
		}

		if (req.method === "POST" && p === "/api/report") {
			try {
				const body = JSON.parse(await readBody(req));
				const task = ingest(store, body);
				return json(res, 200, {
					ok: true,
					task: { name: task.name, state: task.state },
					commands: drain(task.name),
				});
			} catch (e) {
				log("[report] " + (e?.message || e));
				return json(res, 400, { ok: false, error: String(e?.message || e) });
			}
		}

		if (req.method === "GET" && p === "/api/commands") {
			const name = url.searchParams.get("name") || "";
			return json(res, 200, { commands: drain(name) });
		}

		if (req.method === "POST" && /^\/api\/tasks\/[^/]+\/abort$/.test(p)) {
			const name = decodeURIComponent(p.split("/")[3]);
			if (!store.get(name)) return json(res, 404, { ok: false, error: "not found" });
			return json(res, 200, { ok: true, queued: commands.push(name, { action: "abort" }) });
		}

		if (req.method === "POST" && /^\/api\/tasks\/[^/]+\/answer$/.test(p)) {
			const name = decodeURIComponent(p.split("/")[3]);
			if (!store.get(name)) return json(res, 404, { ok: false, error: "not found" });
			let body = {};
			try {
				body = JSON.parse(await readBody(req));
			} catch {
				body = {};
			}
			const text = String(body.body || "").trim();
			if (!text) return json(res, 400, { ok: false, error: "body required" });
			return json(res, 200, { ok: true, queued: commands.push(name, { action: "nudge", body: text }) });
		}

		if (req.method === "POST" && p === "/api/review") {
			let body = {};
			try {
				body = JSON.parse(await readBody(req));
			} catch {
				body = {};
			}
			const name = String(body.name || "");
			if (!name || !store.get(name)) return json(res, 404, { ok: false, error: "unknown task" });
			const decision = String(body.decision || "");
			if (!["abort", "keep", "notify"].includes(decision)) {
				return json(res, 400, { ok: false, error: "decision must be abort|keep|notify" });
			}
			store.setJudged(name, {
				decision,
				reason: String(body.reason || ""),
				at: Date.now(),
				by: String(body.by || "supervisor"),
			});
			if (decision === "abort") commands.push(name, { action: "abort" });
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
