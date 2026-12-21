// adapter-codex.test.js —— Codex 侧车：hello 注册 → nudge → 调 codex queue。
// 假 codex 可执行文件记 argv，不碰真 Codex。
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { bootDaemon, get, post, waitFor } from "./helpers/server.js";
import { spawnNode, stopChild, stopAll, makeFakeCli, readInvocations } from "./helpers/spawn.js";
import { makeTempDir } from "./helpers/tmp.js";

const SCRIPT = "plugins/codex/dispatchd-queue.mjs";
after(stopAll);

describe("codex 侧车", () => {
	test("hello 注册 → nudge → codex queue 被调用", async () => {
		const d = await bootDaemon();
		const dir = makeTempDir("dispatchd-codex-");
		const log = join(dir, "cli.log");
		const bin = makeFakeCli(dir, "codex");

		const child = spawnNode(SCRIPT, {
			DISPATCHD_URL: d.base,
			DISPATCHD_NAME: "codex-a",
			DISPATCHD_POLL_MS: "30",
			CODEX_BIN: bin,
			CODEX_THREAD: "T1",
			FAKE_CLI_LOG: log,
		});

		try {
			const { json } = await waitFor(
				async () => {
					const x = await get(d.base, "/api/tasks/codex-a");
					return x.status === 200 ? x : null;
				},
				{ label: "hello" },
			);
			assert.equal(json.external, true);
			assert.equal(json.state, "idle");
			assert.equal(json.agent, "codex");

			await post(d.base, "/api/tasks/codex-a/answer", { body: "接手：统一 seen" });
			await waitFor(() => readInvocations(log).length > 0, { label: "codex queue" });
			const [args] = readInvocations(log);
			assert.deepEqual(args, ["queue", "--thread", "T1", "--message", "接手：统一 seen"]);
		} finally {
			await stopChild(child);
			await d.close();
		}
	});

	test("调度台没起：侧车不崩，继续重试", async () => {
		const child = spawnNode(SCRIPT, {
			DISPATCHD_URL: "http://127.0.0.1:1",
			DISPATCHD_NAME: "codex-down",
			DISPATCHD_POLL_MS: "20",
			CODEX_THREAD: "T1",
		});
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(child.exitCode, null, "进程应还活着");
		await stopChild(child);
	});
});
