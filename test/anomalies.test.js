// anomalies.test.js —— 问题队列：内存 + claim-on-return（取走即清），不落盘。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { bootDaemon, post, get, sleep } from "./helpers/server.js";

async function trigger(d, name = "pi-a") {
	await post(d.base, "/api/report", { name, event: "tool_start", toolName: "bash" });
	d.router.tick(Date.now() + 10_000_000);
}

describe("问题队列", () => {
	test("工具卡住产生一条带序号的问题", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			await trigger(d);
			const { json } = await get(d.base, "/api/anomalies?wait=0");
			assert.equal(json.anomalies.length, 1);
			assert.equal(json.anomalies[0].name, "pi-a");
			assert.equal(json.anomalies[0].kind, "tool-stuck");
			assert.ok(json.anomalies[0].seq > 0);
		} finally {
			await d.close();
		}
	});

	test("取走即清：第二次取返回空", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			await trigger(d);
			const first = await get(d.base, "/api/anomalies?wait=0");
			assert.equal(first.json.anomalies.length, 1);

			const second = await get(d.base, "/api/anomalies?wait=0");
			assert.deepEqual(second.json.anomalies, [], "取走后就没了");
		} finally {
			await d.close();
		}
	});

	test("peek=1 只看不取", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			await trigger(d);
			const a = await get(d.base, "/api/anomalies?wait=0&peek=1");
			const b = await get(d.base, "/api/anomalies?wait=0&peek=1");
			assert.equal(a.json.anomalies.length, 1);
			assert.equal(b.json.anomalies.length, 1, "peek 不消费");

			const taken = await get(d.base, "/api/anomalies?wait=0");
			assert.equal(taken.json.anomalies.length, 1, "真正取走");
			const empty = await get(d.base, "/api/anomalies?wait=0");
			assert.deepEqual(empty.json.anomalies, []);
		} finally {
			await d.close();
		}
	});

	test("长轮询：等待期间出现新问题会立刻返回", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			const pending = get(d.base, "/api/anomalies?wait=5");
			await sleep(100);
			await trigger(d, "pi-late");
			const { json } = await pending;
			assert.equal(json.anomalies.length, 1);
			assert.equal(json.anomalies[0].name, "pi-late");
		} finally {
			await d.close();
		}
	});

	test("长轮询超时返回空", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			const started = Date.now();
			const { json } = await get(d.base, "/api/anomalies?wait=1");
			assert.deepEqual(json.anomalies, []);
			assert.ok(Date.now() - started >= 900);
		} finally {
			await d.close();
		}
	});

	test("同一类问题重复 tick 不重复入队", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			await trigger(d);
			d.router.tick(Date.now() + 20_000_000);
			const { json } = await get(d.base, "/api/anomalies?wait=0&peek=1");
			assert.equal(json.anomalies.length, 1);
		} finally {
			await d.close();
		}
	});
});
