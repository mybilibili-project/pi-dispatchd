// settings.test.js —— 配置落盘；台账不落盘（那是 store 的事）。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Settings } from "../src/settings.js";

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "supervisor-cfg-"));
const tmpFile = () => path.join(tmpDir(), "config.json");

describe("配置：落盘", () => {
	test("manage 后新实例能读回", () => {
		const file = tmpFile();
		const a = new Settings({ file });
		a.manage("pi-a");
		assert.ok(fs.existsSync(file), "配置文件应被创建");

		const b = new Settings({ file });
		assert.deepEqual(b.listManaged(), ["pi-a"]);
		assert.ok(b.isManaged("pi-a"));
		assert.ok(!b.isManaged("pi-b"));
	});

	test("unmanage 后新实例也不再有", () => {
		const file = tmpFile();
		const a = new Settings({ file });
		a.manage("pi-a");
		a.unmanage("pi-a");
		const b = new Settings({ file });
		assert.deepEqual(b.listManaged(), []);
	});

	test("原子写：不残留 .tmp", () => {
		const file = tmpFile();
		const s = new Settings({ file });
		s.manage("pi-a");
		assert.ok(!fs.existsSync(`${file}.tmp`));
	});

	test("文件损坏 → 用初值，不崩", () => {
		const file = tmpFile();
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "{ not json");
		const s = new Settings({ file, initialManaged: ["pi-x"] });
		assert.deepEqual(s.listManaged(), ["pi-x"]);
		// 还能继续写
		s.manage("pi-y");
		assert.deepEqual(new Settings({ file }).listManaged().sort(), ["pi-x", "pi-y"]);
	});

	test("环境变量初值只在文件里没有 managed 时生效", () => {
		const file = tmpFile();
		const s = new Settings({ file, initialManaged: ["pi-a"] });
		assert.deepEqual(s.listManaged(), ["pi-a"], "无文件时用初值");
		s.manage("pi-b");
		const t = new Settings({ file, initialManaged: ["pi-zzz"] });
		assert.deepEqual(t.listManaged().sort(), ["pi-a", "pi-b"], "有文件时以文件为准");
	});
});

describe("配置：可关闭落盘（测试用）", () => {
	test("file: null 不产生任何文件", () => {
		const s = new Settings({ file: null, initialManaged: ["pi-a"] });
		s.manage("pi-b");
		assert.deepEqual(s.listManaged().sort(), ["pi-a", "pi-b"]);
		assert.equal(s.file, null);
	});
});
