// server-answer.test.js —— 人应答回流：POST /api/tasks/:name/answer → nudge 命令。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { bootDaemon, post, get } from "./helpers/server.js";

describe("人应答回流", () => {
	test("answer 入队 nudge", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/tasks/pi-a/answer", { body: "用 A 方案" });
			assert.equal(r.json.queued, 1);

			const { json } = await get(d.base, "/api/commands?name=pi-a");
			assert.equal(json.commands.length, 1);
			assert.equal(json.commands[0].action, "nudge");
			assert.equal(json.commands[0].body, "用 A 方案");
		} finally {
			await d.close();
		}
	});

	test("空 body → 400", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "turn_start" });
			const r = await post(d.base, "/api/tasks/pi-a/answer", { body: "   " });
			assert.equal(r.status, 400);
			assert.equal(r.json.ok, false);
		} finally {
			await d.close();
		}
	});

	test("不存在的任务 → 404", async () => {
		const d = await bootDaemon();
		try {
			const r = await post(d.base, "/api/tasks/nobody/answer", { body: "x" });
			assert.equal(r.status, 404);
		} finally {
			await d.close();
		}
	});
});
