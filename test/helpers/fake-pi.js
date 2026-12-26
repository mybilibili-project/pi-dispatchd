// 假 pi ExtensionAPI：只实现扩展用到的 `on` 和 `sendMessage`。
// 照搬 agentlink 的「假 Pi 记录调用」思路——不启真 pi、不耗 token、不碰会话文件。
export function makeFakePi({ sessionId = "sid-test", cwd = "/work/x", idle = false } = {}) {
	const handlers = new Map();
	const commands = new Map();
	const notices = [];
	const aborts = [];
	const sent = [];
	let abortThrows = false;
	let sendThrows = false;
	let isIdle = idle;

	const ctx = {
		sessionManager: {
			getSessionId: () => sessionId,
			getCwd: () => cwd,
		},
		cwd,
		isIdle: () => isIdle,
		ui: { notify: (text) => notices.push(text) },
		abort: () => {
			if (abortThrows) throw new Error("extension ctx is stale");
			aborts.push(Date.now());
		},
	};

	const pi = {
		on: (event, fn) => {
			handlers.set(event, fn);
		},
		sendMessage: (msg, opts) => {
			if (sendThrows) throw new Error("send failed");
			sent.push({ msg, opts });
		},
		registerCommand: (name, def) => {
			commands.set(name, def);
		},
	};

	return {
		pi,
		handlers,
		commands,
		notices,
		aborts,
		sent,
		ctx,
		async fire(event, payload = {}) {
			const fn = handlers.get(event);
			if (!fn) return undefined;
			return fn(payload, ctx);
		},
		has: (event) => handlers.has(event),
		setAbortThrows: (v) => {
			abortThrows = v;
		},
		setSendThrows: (v) => {
			sendThrows = v;
		},
		setIdle: (v) => {
			isIdle = v;
		},
	};
}
