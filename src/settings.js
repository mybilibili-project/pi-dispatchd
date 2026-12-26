// 配置：落盘。白名单这种「下次启动还要用」的东西属于配置，不是状态。
// 台账不在这里——那是易失状态，见 store.js。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_CONFIG_FILE =
	process.env.SUPERVISOR_CONFIG || path.join(os.homedir(), ".pi-supervisor", "config.json");

export class Settings {
	/**
	 * @param {object} opts
	 * @param {string|null} opts.file   配置文件路径；null = 纯内存（测试用，不落盘）
	 * @param {string[]}   opts.initialManaged  配置文件里没有 managed 时用的初值（来自环境变量）
	 */
	constructor({ file = DEFAULT_CONFIG_FILE, initialManaged = [] } = {}) {
		this.file = file;
		this.data = { managed: [...initialManaged].map(String) };
		this.load();
	}

	load() {
		if (!this.file) return;
		try {
			const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
			if (Array.isArray(raw?.managed)) this.data.managed = raw.managed.map(String);
		} catch {
			// 没有文件 / 坏文件 = 保留初值
		}
	}

	save() {
		if (!this.file) return;
		fs.mkdirSync(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.tmp`;
		fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`);
		fs.renameSync(tmp, this.file);
	}

	get managed() {
		return this.data.managed;
	}

	listManaged() {
		return [...this.data.managed];
	}

	manage(name) {
		const n = String(name);
		if (!this.data.managed.includes(n)) {
			this.data.managed.push(n);
			this.save();
		}
		return this.listManaged();
	}

	unmanage(name) {
		const n = String(name);
		this.data.managed = this.data.managed.filter((x) => x !== n);
		this.save();
		return this.listManaged();
	}

	/** 空名单 = 全部纳入 */
	isManaged(name) {
		return this.data.managed.length === 0 || this.data.managed.includes(String(name));
	}
}
