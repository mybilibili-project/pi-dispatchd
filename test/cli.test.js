// cli.test.js —— CLI 的错误路径：没子命令打用法，调度台没起时报错退出（不静默）。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(ROOT, "src", "index.js");

async function cli(args, env = {}) {
	try {
		const { stdout, stderr } = await run(process.execPath, [CLI, ...args], {
			env: { ...process.env, ...env },
			timeout: 10_000,
		});
		return { code: 0, stdout, stderr };
	} catch (e) {
		return { code: e.code ?? 1, stdout: e.stdout || "", stderr: e.stderr || "" };
	}
}

describe("CLI", () => {
	test("没有子命令 → 打用法并退出 1", async () => {
		const r = await cli(["nope"]);
		assert.equal(r.code, 1);
		assert.match(r.stdout + r.stderr, /用法: pi-supervisor/);
		assert.match(r.stdout + r.stderr, /continue/);
		assert.match(r.stdout + r.stderr, /done/);
	});

	test("调度台没起 → 明确报错并退出 2（不是静默）", async () => {
		const r = await cli(["status"], { SUPERVISOR_URL: "http://127.0.0.1:1" });
		assert.equal(r.code, 2);
		assert.match(r.stderr, /调度台没起/);
	});

	test("缺参数 → 退出 1 并给用法", async () => {
		for (const cmd of ["review", "abort", "continue", "done", "keep"]) {
			const r = await cli([cmd], { SUPERVISOR_URL: "http://127.0.0.1:1" });
			assert.equal(r.code, 1, cmd);
			assert.match(r.stderr, /用法/, cmd);
		}
	});
});

// ---- 有调度台时：各子命令端到端 ----
import { bootDaemon, post, get } from "./helpers/server.js";

describe("CLI 对着真调度台", () => {
	test("status / blocked / review / abort / keep / continue / done 全链路", async () => {
		const d = await bootDaemon();
		const env = { SUPERVISOR_URL: d.base };
		try {
			// 空台账
			let r = await cli(["status"], env);
			assert.equal(r.code, 0);
			assert.match(r.stdout, /没有需要看的会话/);

			// 登记 + 回合 → 产生 round-review
			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "统一 seen", cwd: "/w" });
			await post(d.base, "/api/report", { name: "pi-a", event: "round", rounds: 2, text: "改了 3 处" });

			r = await cli(["blocked"], env);
			assert.match(r.stdout, /pi-a/);
			assert.match(r.stdout, /round-review/);

			r = await cli(["review", "pi-a"], env);
			assert.match(r.stdout, /目标: 统一 seen/);
			assert.match(r.stdout, /改了 3 处/);
			assert.match(r.stdout, /continue/);

			r = await cli(["continue", "pi-a", "下一步：跑 npm test"], env);
			assert.equal(r.code, 0);
			const cmd = await get(d.base, "/api/commands?name=pi-a");
			assert.equal(cmd.json.commands[0].text, "下一步：跑 npm test");

			r = await cli(["done", "pi-a"], env);
			assert.equal(r.code, 0);
			assert.equal((await get(d.base, "/api/tasks/pi-a")).json.judged.decision, "done");

			// 工具卡住 → keep / abort
			await post(d.base, "/api/report", { name: "pi-b", event: "tool_start", toolName: "bash", toolCallId: "c1" });
			d.router.onDeadline("pi-b");

			r = await cli(["keep", "pi-b", "构建慢，正常"], env);
			assert.equal(r.code, 0);
			assert.equal((await get(d.base, "/api/tasks/pi-b")).json.judged.decision, "keep");

			r = await cli(["abort", "pi-b"], env);
			assert.equal(r.code, 0);
			assert.equal(JSON.parse(r.stdout).queued, 1);
		} finally {
			await d.close();
		}
	});

	test("watch 0 → 立刻返回现有问题，不卡住", async () => {
		const d = await bootDaemon();
		try {
			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "g" });
			await post(d.base, "/api/report", { name: "pi-a", event: "round", rounds: 1, text: "x" });

			const r = await cli(["watch", "0"], { SUPERVISOR_URL: d.base });
			assert.equal(r.code, 0);
			assert.match(r.stdout, /问题 #/);
			assert.match(r.stdout, /round-review/);
		} finally {
			await d.close();
		}
	});
});
