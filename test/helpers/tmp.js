// 测试临时目录：统一创建，进程退出时递归删除。
// 照搬 agentlink 的 test/helpers/tmp.js——避免每次跑测试都把 /tmp/dispatchd-* 留下。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const created = new Set();
let hooked = false;

function hookCleanup() {
	if (hooked) return;
	hooked = true;
	process.once("exit", () => {
		for (const dir of created) {
			try {
				rmSync(dir, { recursive: true, force: true });
			} catch {
				// 尽力清理
			}
		}
		created.clear();
	});
}

export function makeTempDir(prefix) {
	hookCleanup();
	const dir = mkdtempSync(join(tmpdir(), prefix));
	created.add(dir);
	return dir;
}
