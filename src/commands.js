// 命令通道：调度台 → agent 进程。
// agent 扩展常驻轮询 /api/commands 取走；调度台从不主动连 agent。
export class CommandQueue {
	constructor() {
		this.map = new Map();
	}

	push(name, cmd) {
		const list = this.map.get(name) || [];
		list.push({ ...cmd, at: Date.now() });
		this.map.set(name, list);
		return list.length;
	}

	drain(name) {
		const list = this.map.get(name) || [];
		this.map.delete(name);
		return list;
	}

	size(name) {
		return (this.map.get(name) || []).length;
	}
}
