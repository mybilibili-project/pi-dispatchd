// anomalies.test.js —— 异常流水与长轮询。平台只广播，不处置。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { bootDaemon, post, get, sleep } from "./helpers/server.js";

async function trigger(d, name = "pi-a") {
	await post(d.base, "/api/report", { name, event: "tool_start", toolName: "bash" });
	d.router.tick(Date.now() + 10_000_000);
}

describe("异常流水", () => {
	test("标记 blocked 时产生一条带序号的异常", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			await trigger(d);
			const { json } = await get(d.base, "/api/anomalies?since=0&wait=0");
			assert.equal(json.anomalies.length, 1);
			assert.equal(json.anomalies[0].name, "pi-a");
			assert.equal(json.anomalies[0].kind, "tool-stuck");
			assert.ok(json.anomalies[0].seq > 0);
		} finally {
			await d.close();
		}
	});

	test("游标之后没有新异常 → 空数组", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			await trigger(d);
			const { json } = await get(d.base, "/api/anomalies?since=1&wait=0");
			assert.deepEqual(json.anomalies, []);
		} finally {
			await d.close();
		}
	});

	test("长轮询：等待期间出现新异常会立刻返回", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			const pending = get(d.base, "/api/anomalies?since=0&wait=5");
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
			const { json } = await get(d.base, "/api/anomalies?since=0&wait=1");
			assert.deepEqual(json.anomalies, []);
			assert.ok(Date.now() - started >= 900);
		} finally {
			await d.close();
		}
	});

	test("反复卡住只产生新序号，不重复记账同一 tick", async () => {
		const d = await bootDaemon({ hungMs: 1000 });
		try {
			await trigger(d);
			d.router.tick(Date.now() + 20_000_000); // 同一类阻塞
			const { json } = await get(d.base, "/api/anomalies?since=0&wait=0");
			assert.equal(json.anomalies.length, 1);
		} finally {
			await d.close();
		}
	});
});
