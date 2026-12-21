// 共享桥：从 agentlink 的 plugins/lib/bridge.js 改过来，但方向是反的。
//   agentlink：relay 有消息 → 桥取走 → 注入 agent
//   dispatchd：agent 有事件 → 上报调度台；调度台有命令 → 桥取走 → 注入 agent
// 不写任何 agent 的 session 文件（单写者原则）。
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const trimBase = (s) => String(s || "http://127.0.0.1:7788").replace(/\/+$/, "");

async function withTimeout(fn, timeoutMs) {
	const ctrl = new AbortController();
	const t = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
		return await fn(ctrl.signal);
	} finally {
		clearTimeout(t);
	}
}

/** 上报一次事件；返回调度台顺带下发的命令（通常为空）。失败静默。 */
export async function report(base, name, payload, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
	if (!name) return [];
	try {
		return await withTimeout(async (signal) => {
			const res = await fetchImpl(`${trimBase(base)}/api/report`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name, ...payload }),
				signal,
			});
			if (!res.ok) return [];
			const data = await res.json().catch(() => null);
			return Array.isArray(data?.commands) ? data.commands : [];
		}, timeoutMs);
	} catch {
		return [];
	}
}

/** 取走调度台给本名字的命令。失败静默。 */
export async function pollCommands(base, name, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
	if (!name) return [];
	try {
		return await withTimeout(async (signal) => {
			const res = await fetchImpl(`${trimBase(base)}/api/commands?name=${encodeURIComponent(name)}`, { signal });
			if (!res.ok) return [];
			const data = await res.json().catch(() => null);
			return Array.isArray(data?.commands) ? data.commands : [];
		}, timeoutMs);
	} catch {
		return [];
	}
}

/** 带超时的子进程执行（spawn），返回 { code, signal, stdout, stderr, timedOut }。 */
export async function runCommand(command, args = [], { env = process.env, timeoutMs = 15000, input, cwd } = {}) {
	const { spawn } = await import("node:child_process");
	return new Promise((resolve) => {
		const child = spawn(command, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				child.kill("SIGKILL");
			} catch {
				/* already gone */
			}
		}, Math.max(1, timeoutMs));
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		child.stderr.on("data", (d) => {
			stderr += d;
		});
		child.on("error", (e) => {
			clearTimeout(timer);
			resolve({ code: -1, signal: null, stdout, stderr: stderr + String(e?.message || e), error: e });
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal, stdout, stderr, timedOut });
		});
		if (input !== undefined) {
			try {
				child.stdin.end(input);
			} catch {
				/* ignore */
			}
		} else child.stdin.end();
	});
}

/**
 * 常驻轮询命令通道。onCommand 收到 abort/nudge。
 * 注意：本机监管，不做跨机；URL 只允许回环。
 */
export async function runAdapter({
	base = process.env.DISPATCHD_URL,
	name = process.env.DISPATCHD_NAME,
	intervalMs = Number(process.env.DISPATCHD_POLL_MS || 3000),
	onCommand,
	log = (m) => console.error(m),
	signal,
} = {}) {
	if (!name) throw new Error("DISPATCHD_NAME is required");
	while (!signal?.aborted) {
		const cmds = await pollCommands(base, name);
		for (const c of cmds) {
			try {
				await onCommand(c);
			} catch (e) {
				log(`[dispatchd] 命令执行失败: ${e?.message || e}`);
			}
		}
		await sleep(intervalMs);
	}
}
