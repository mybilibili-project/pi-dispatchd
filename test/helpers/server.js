// 测试用启动助手：纯内存 Store + server + router，绑 0 由内核挑端口。
// 照搬 agentlink 的 test/helpers/server.js 思路：消灭各测试里的 before/boot 样板。
import net from "node:net";
import { Store } from "../../src/store.js";
import { createServer } from "../../src/server.js";
import { createRouter } from "../../src/router.js";
import { Settings } from "../../src/settings.js";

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
 * tickMs > 0 时自动跑调度循环。
 */
export async function bootDaemon({ hungMs = 120_000, tickMs = 0, managed = [] } = {}) {
	// 测试不落盘：file: null
	const settings = new Settings({ file: null, initialManaged: managed });
	const store = new Store({ settings });
	const router = createRouter(store, { hungMs, log: () => {} });
	const server = createServer({ store, log: () => {}, onTick: () => router.tick() });
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const port = server.address().port;

	let timer = null;
	if (tickMs > 0) {
		timer = setInterval(() => {
			try {
				router.tick();
			} catch {
				// 测试里吞掉
			}
		}, tickMs);
		timer.unref?.();
	}

	return {
		store,
		settings,
		server,
		router,
		port,
		base: `http://127.0.0.1:${port}`,
		close: () => {
			clearInterval(timer);
			return new Promise((r) => server.close(r));
		},
	};
}
