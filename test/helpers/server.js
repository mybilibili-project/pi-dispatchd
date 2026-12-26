// 测试用启动助手：纯内存 Store + server + router，绑 0 由内核挑端口。
// 照搬 agentlink 的 test/helpers/server.js 思路：消灭各测试里的 before/boot 样板。
import net from "node:net";
import { Store } from "../../src/store.js";
import { createServer } from "../../src/server.js";
import { createRouter } from "../../src/router.js";
import { createDeadlines } from "../../src/deadline.js";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 让内核分配一个空闲端口（绑 0 再关），给需要显式端口的场景用 */
export function freePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
	});
}

export async function waitFor(fn, { timeoutMs = 5000, everyMs = 25, label = "condition" } = {}) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const v = await fn();
		if (v) return v;
		await sleep(everyMs);
	}
	throw new Error(`timeout waiting for ${label}`);
}

export const post = (base, p, body) =>
	fetch(base + p, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body ?? {}),
	}).then(async (r) => ({ status: r.status, json: await r.json() }));

export const get = (base, p) =>
	fetch(base + p).then(async (r) => ({ status: r.status, json: await r.json() }));

/**
 * 起一个隔离的调度台。纯内存台账 + 随机端口，互不干扰。
 * hungMs 决定「工具卡住」的截止时间；测试里可以直接 deadlines.arm(name, ms) 触发。
 */
export async function bootDaemon({ hungMs = 120_000 } = {}) {
	const store = new Store();
	const router = createRouter(store, { log: () => {} });
	const deadlines = createDeadlines({ ms: hungMs, onFire: (n) => router.onDeadline(n) });
	const server = createServer({ store, log: () => {}, router, deadlines });
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const port = server.address().port;


	return {
		store,
		server,
		deadlines,
		router,
		port,
		base: `http://127.0.0.1:${port}`,
		close: () => {
			deadlines.clear();
			// SSE 是长连接：不主动掐掉，server.close() 会一直等着
			for (const set of server.streams?.values() ?? []) {
				for (const res of set) {
					try {
						res.end();
					} catch {
						// 已经断了
					}
				}
			}
			server.closeAllConnections?.();
			return new Promise((r) => server.close(r));
		},
	};
}
