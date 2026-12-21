// 台账：本机所有 agent 的任务状态。
// 单文件原子写（tmp + rename），调度循环只读它，不轮询任何 agent。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const rid = (p) => `${p}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
const now = () => Date.now();

export class Store extends EventEmitter {
	constructor(dir) {
		super();
		this.setMaxListeners(0);
		this.dir = dir;
		fs.mkdirSync(dir, { recursive: true });
		this.file = path.join(dir, "tasks.json");
		this.tasks = new Map();
		this.seq = 0;
		this.load();
	}

	load() {
		try {
			const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
			for (const [k, v] of Object.entries(raw.tasks || {})) this.tasks.set(k, v);
		} catch {
			// 首次运行：没有文件就是空台账
		}
	}

	save() {
		const tmp = this.file + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify({ version: 1, tasks: Object.fromEntries(this.tasks) }, null, 2));
		fs.renameSync(tmp, this.file);
	}

	/** 按名字取任务；没有就建一个 */
	upsert(name, patch = {}) {
		let t = this.tasks.get(name);
		if (!t) {
			t = {
				id: rid("t"),
				name,
				cwd: "",
				agent: "",
				state: "running",
				blocker: null,
				tool: null,
				result: "",
				attempts: 0,
				startedAt: now(),
				updatedAt: now(),
			};
			this.tasks.set(name, t);
		}
		Object.assign(t, patch);
		t.updatedAt = now();
		this.save();
		this.emit("task", t);
		return t;
	}

	get(name) {
		return this.tasks.get(name) || null;
	}

	list() {
		return [...this.tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt);
	}

	/** 调度器写状态（不是 agent 上报） */
	setState(name, state, blocker = null) {
		const t = this.tasks.get(name);
		if (!t) return null;
		t.state = state;
		t.blocker = blocker;
		if (blocker) t.attempts = (t.attempts || 0) + 1;
		t.updatedAt = now();
		this.save();
		this.emit("task", t);
		return t;
	}

	/** 记录一次阻塞，供监工看历史；清掉上一轮判断 */
	addBlock(name, block) {
		const t = this.tasks.get(name);
		if (!t) return null;
		const list = t.blocks || [];
		list.push(block);
		t.blocks = list.slice(-20);
		t.judgingAt = null;
		t.judged = null;
		t.updatedAt = now();
		this.save();
		this.emit("task", t);
		return t;
	}

	/** 记监工的结论 */
	setJudged(name, judgment) {
		const t = this.tasks.get(name);
		if (!t) return null;
		t.judged = judgment;
		t.updatedAt = now();
		this.save();
		this.emit("task", t);
		return t;
	}

	/** 标记已向监工发出审查请求 */
	setJudging(name, at = now()) {
		const t = this.tasks.get(name);
		if (!t) return null;
		t.judgingAt = at;
		t.updatedAt = at;
		this.save();
		this.emit("task", t);
		return t;
	}

	/** 异常序号：监工用 watch 长轮询时靠它做游标 */
	nextSeq() {
		this.seq += 1;
		return this.seq;
	}
}
