// 适配器测试助手：起子进程、等它退出、进程级清理。
// 思路照搬 agentlink 的 plugin-agents.test.js（spawnNode / track / stopChild / waitFor）。
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { join, resolve } from "node:path";
import { writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const KILL = new Set();

export function track(child) {
	KILL.add(child);
	return child;
}

export async function stopChild(child, timeoutMs = 2000) {
	if (!child || child.exitCode !== null || child.signalCode !== null) {
		KILL.delete(child);
		return;
	}
	child.kill("SIGTERM");
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
		await new Promise((r) => setTimeout(r, 25));
	}
	if (child.exitCode === null && child.signalCode === null) {
		try {
			child.kill("SIGKILL");
		} catch {
			/* gone */
		}
	}
	KILL.delete(child);
}

export async function stopAll() {
	for (const c of [...KILL]) await stopChild(c);
}

export function spawnNode(script, env = {}) {
	const child = spawn(process.execPath, [join(ROOT, script)], {
		env: { ...process.env, ...env },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stderr = "";
	child.stderr.on("data", (d) => {
		stderr += d;
	});
	child.getStderr = () => stderr;
	return track(child);
}

/** 跑一次脚本，喂 stdin，收集 stdout / stderr / 退出码（给 claude hook 用）。 */
export function runOnce(script, { env = {}, input = "", timeoutMs = 15000 } = {}) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [join(ROOT, script)], {
			env: { ...process.env, ...env },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
				/* gone */
			}
		}, timeoutMs);
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		child.stderr.on("data", (d) => {
			stderr += d;
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal, stdout, stderr });
		});
		child.stdin.end(input);
	});
}

/** 造一个假 CLI：把 argv 追加到 FAKE_CLI_LOG。 */
export function makeFakeCli(dir, name, envKey = "FAKE_CLI_LOG") {
	const bin = join(dir, name);
	writeFileSync(
		bin,
		`#!/usr/bin/env node\nimport { appendFileSync } from "node:fs";\nappendFileSync(process.env.${envKey}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`,
		{ mode: 0o755 },
	);
	chmodSync(bin, 0o755);
	return bin;
}

export function readInvocations(logFile) {
	if (!existsSync(logFile)) return [];
	return readFileSync(logFile, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}
