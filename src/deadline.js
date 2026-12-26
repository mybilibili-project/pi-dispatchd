// 截止时间调度：事件武装，到点触发一次，之后自毁。
// 不是轮询——空闲时这里一个定时器都没有。
export function createDeadlines({ onFire, ms, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
	const timers = new Map();

	function arm(name, overrideMs) {
		disarm(name);
		const t = setTimer(() => {
			timers.delete(name);
			try {
				onFire(name);
			} catch {
				// 触发失败不影响进程
			}
		}, overrideMs ?? ms);
		t?.unref?.();
		timers.set(name, t);
	}

	function disarm(name) {
		const t = timers.get(name);
		if (t !== undefined) {
			clearTimer(t);
			timers.delete(name);
		}
	}

	function clear() {
		for (const t of timers.values()) clearTimer(t);
		timers.clear();
	}

	const size = () => timers.size;

	return { arm, disarm, clear, size };
}
