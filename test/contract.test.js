// contract.test.js —— 场景表 ↔ HTTP 端点 ↔ CLI 的一致性契约。
// 场景里写了什么处置，就必须真的有那条路可走；否则监工看到的命令是假的。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS } from "../src/scenarios/index.js";
import { bootDaemon, post, get } from "./helpers/server.js";
import { cli } from "./helpers/cli.js";

/** 监工动作 → HTTP 端点 */
const ENDPOINTS = {
	abort: (name) => `/api/tasks/${name}/abort`,
	continue: (name) => `/api/tasks/${name}/continue`,
	done: (name) => `/api/tasks/${name}/done`,
	keep: (name) => `/api/tasks/${name}/judge`,
};

/** 监工动作 → CLI 子命令 */
const COMMANDS = {
	abort: (name) => ["abort", name],
	continue: (name) => ["continue", name, "继续"],
	done: (name) => ["done", name],
	keep: (name) => ["keep", name, "放过"],
};

describe("场景 ↔ 端点契约", () => {
	test("每个场景声明的处置都有对应端点", () => {
		for (const s of SCENARIOS) {
			for (const d of s.decisions) {
				assert.ok(ENDPOINTS[d], `场景 ${s.id} 声明了未知处置 ${d}`);
			}
		}
	});

	test("每个处置端点都真的能用（200），并且都入队了命令或记了结论", async () => {
		const d = await bootDaemon();
		try {
			for (const s of SCENARIOS) {
				for (const action of s.decisions) {
					const name = `pi-${s.id}-${action}`;
					await post(d.base, "/api/report", { name, event: "register", objective: "g" });
					const r = await post(d.base, ENDPOINTS[action](name), { text: "继续", reason: "原因" });
					assert.equal(r.status, 200, `${s.id} 的 ${action} 端点不可用`);

					const t = await get(d.base, `/api/tasks/${name}`);
					assert.equal(t.json.judged.decision, action, `${action} 要记进台账`);
				}
			}
		} finally {
			await d.close();
		}
	});

	test("每个处置都有对应 CLI 子命令，且不会打出用法错误", async () => {
		const d = await bootDaemon();
		try {
			const seen = new Set();
			for (const s of SCENARIOS) {
				for (const action of s.decisions) {
					if (seen.has(action)) continue;
					seen.add(action);
					const name = `pi-cli-${action}`;
					await post(d.base, "/api/report", { name, event: "register", objective: "g" });
					const r = await cli(COMMANDS[action](name), { SUPERVISOR_URL: d.base });
					assert.equal(r.code, 0, `CLI ${action} 失败: ${r.stderr}`);
					assert.doesNotMatch(r.stdout + r.stderr, /用法:/, `CLI 不认 ${action}`);
				}
			}
		} finally {
			await d.close();
		}
	});

	test("review 打出来的命令，逐个都能跑通", async () => {
		const d = await bootDaemon();
		try {
			// 造一条 round-review
			await post(d.base, "/api/report", { name: "pi-a", event: "register", objective: "统一 seen" });
			await post(d.base, "/api/report", { name: "pi-a", event: "round", rounds: 1, text: "改完了" });

			const review = await cli(["review", "pi-a"], { SUPERVISOR_URL: d.base });
			assert.equal(review.code, 0);

			// 从输出里抽出 "pi-supervisor <cmd> pi-a" 这类行，逐个真跑
			const lines = review.stdout
				.split("\n")
				.map((l) => l.trim())
				.filter((l) => l.startsWith("pi-supervisor "))
				.map((l) => l.replace(/^pi-supervisor\s+/, "").split(/\s+/));
			assert.ok(lines.length >= 3, `应该给出 continue/done/abort，实际: ${JSON.stringify(lines)}`);

			for (const [cmd] of lines) {
				const name = `pi-run-${cmd}`;
				await post(d.base, "/api/report", { name, event: "register", objective: "g" });
				const args = COMMANDS[cmd](name);
				const r = await cli(args, { SUPERVISOR_URL: d.base });
				assert.equal(r.code, 0, `review 打出的 ${cmd} 跑不通: ${r.stderr}`);
			}
		} finally {
			await d.close();
		}
	});
});
