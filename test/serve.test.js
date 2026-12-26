// serve.test.js —— 真起一个调度台进程：监听、接线（截止时间/事件场景）、优雅退出。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freePort, get, post, sleep, waitFor } from "./helpers/server.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(ROOT, "src", "index.js");

/** 起一个真调度台进程 */
async function startServe(extraEnv = {}) {
	const port = await freePort();
	const child = spawn(process.execPath, [CLI, "serve"], {
		env: { ...process.env, SUPERVISOR_PORT: String(port), ...extraEnv },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const out = [];
	const err = [];
	child.stdout.on("data", (d) => out.push(String(d)));
	child.stderr.on("data", (d) => err.push(String(d)));

	const base = `http://127.0.0.1:${port}`;
	await waitFor(
		async () => {
			try {
				const r = await get(base, "/healthz");
				return r.status === 200;
			} catch {
				return false;
			}
		},
		{ timeoutMs: 8000, label: "serve listening" },
	);

	return {
		child,
		base,
		stdout: () => out.join(""),
		stderr: () => err.join(""),
		stop: (signal = "SIGTERM") => {
			const exited = new Promise((resolve) => child.once("exit", (code, sig) => resolve({ code, sig })));
			child.kill(signal);
			return exited;
		},
	};
}

describe("serve（真进程）", () => {
	test("起来后打印监听信息和阈值，healthz 可用", async () => {
		const s = await startServe({ SUPERVISOR_HUNG_MS: "300" });
		try {
			const r = await get(s.base, "/healthz");
			assert.equal(r.status, 200);
			assert.equal(r.json.ok, true);

			const text = s.stdout();
			assert.match(text, /pi-supervisor 监听 http:\/\/127\.0\.0\.1:\d+/);
			assert.match(text, /事件武装，不轮询/);
			assert.match(text, /工具卡住阈值=300ms|工具卡住阈值=0s/);
		} finally {
			await s.stop();
		}
	});

	test("接线正确：tool_start 武装截止时间，到点后自动产生 tool-stuck", async () => {
		const s = await startServe({ SUPERVISOR_HUNG_MS: "250" });
		try {
			await post(s.base, "/api/report", {
				name: "pi-s",
				event: "tool_start",
				toolName: "bash",
				toolCallId: "c1",
				cwd: "/w",
			});

			// 到点前不该有问题
			const early = await get(s.base, "/api/anomalies?wait=0&peek=1");
			assert.equal(early.json.anomalies.length, 0, "还没到阈值");

			// 到点后自动出现（没有任何轮询，靠的是 serve 里接的 onFire）
			const late = await waitFor(
				async () => {
					const r = await get(s.base, "/api/anomalies?wait=0&peek=1");
					return r.json.anomalies.length ? r.json : null;
				},
				{ timeoutMs: 3000, label: "deadline fired" },
			);
			assert.equal(late.anomalies[0].kind, "tool-stuck");
			assert.match(late.anomalies[0].detail, /bash/);
		} finally {
			await s.stop();
		}
	});

	test("tool_end 取消截止时间：不会误报", async () => {
		const s = await startServe({ SUPERVISOR_HUNG_MS: "250" });
		try {
			await post(s.base, "/api/report", { name: "pi-s", event: "tool_start", toolName: "bash", toolCallId: "c1" });
			await post(s.base, "/api/report", { name: "pi-s", event: "tool_end", toolName: "bash", toolCallId: "c1" });
			await sleep(400);

			const r = await get(s.base, "/api/anomalies?wait=0&peek=1");
			assert.equal(r.json.anomalies.length, 0, "工具已经回来了，不该报卡死");
		} finally {
			await s.stop();
		}
	});

	test("SIGTERM 优雅退出（退出码 0）", async () => {
		const s = await startServe();
		const { code } = await s.stop("SIGTERM");
		assert.equal(code, 0);
	});

	test("SIGINT 优雅退出（退出码 0）", async () => {
		const s = await startServe();
		const { code } = await s.stop("SIGINT");
		assert.equal(code, 0);
	});

	test("端口被占用时报错退出，不静默挂着", async () => {
		const first = await startServe();
		try {
			const port = new URL(first.base).port;
			const child = spawn(process.execPath, [CLI, "serve"], {
				env: { ...process.env, SUPERVISOR_PORT: port },
				stdio: ["ignore", "pipe", "pipe"],
			});
			const err = [];
			child.stderr.on("data", (d) => err.push(String(d)));
			const code = await new Promise((resolve) => child.once("exit", resolve));
			assert.notEqual(code, 0, "端口占用应非零退出");
			assert.match(err.join(""), /EADDRINUSE|address already in use/i);
		} finally {
			await first.stop();
		}
	});
});
