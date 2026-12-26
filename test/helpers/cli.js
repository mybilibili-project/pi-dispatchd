// cli.js —— 跑一次真 CLI 子进程（拿 stdout/exit code），供 sim 断言"监工看到的输出"。
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const CLI = path.join(ROOT, "src", "index.js");

export async function cli(args, env = {}) {
	try {
		const { stdout, stderr } = await run(process.execPath, [CLI, ...args], {
			env: { ...process.env, ...env },
			timeout: 15_000,
		});
		return { code: 0, stdout, stderr };
	} catch (e) {
		return { code: e.code ?? 1, stdout: e.stdout || "", stderr: e.stderr || "" };
	}
}
