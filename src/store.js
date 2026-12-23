// 台账：全内存。**不落盘** —— 状态是易失的，重启即清空。
// 白名单同样不落盘：启动时来自环境变量，运行时可经 API 增删。
import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const rid = (p) => `${p}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
const now = () => Date.now();

export class Store extends EventEmitter {
	constructor({ managed = [] } = {}) {
		super();
		this.setMaxListeners(0);
		this.tasks = new Map();
		this.seq = 0;
		this.managed = new Set((managed || []).map(String));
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
		this.emit("task", t);
		return t;
	}

	/** 记录一次问题，供监工看历史；新问题让上一轮判断失效 */
	addBlock(name, block) {
		const t = this.tasks.get(name);
		if (!t) return null;
		const list = t.blocks || [];
		list.push(block);
		t.blocks = list.slice(-20);
		t.judged = null;
		t.updatedAt = now();
		this.emit("task", t);
		return t;
	}

	/** 记监工的结论（keep / notify） */
	setJudged(name, judgment) {
		const t = this.tasks.get(name);
		if (!t) return null;
		t.judged = judgment;
		t.updatedAt = now();
		this.emit("task", t);
		return t;
	}

	/** 问题序号：监工 watch 时用来排序 */
	nextSeq() {
		this.seq += 1;
		return this.seq;
	}

	// ---- 纳入管理的会话（白名单）----
	// 空 = 全部纳入；非空 = 只纳入名单里的
	isManaged(name) {
		return this.managed.size === 0 || this.managed.has(name);
	}

	manage(name) {
		this.managed.add(String(name));
		return this.listManaged();
	}

	unmanage(name) {
		this.managed.delete(String(name));
		return this.listManaged();
	}

	listManaged() {
		return [...this.managed];
	}
}
