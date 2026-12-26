// 纯渲染：给 CLI 看的表格和时间格式。无副作用、不碰网络，方便单测。
export const pad = (s, n) => String(s ?? "").padEnd(n).slice(0, n);

export function fmtDur(ms) {
	const s = Math.max(0, Math.round(Number(ms) / 1000) || 0);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ${s % 60}s`;
	return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** 台账表格。返回字符串数组，调用方决定怎么输出。 */
export function renderTable(tasks, now = Date.now()) {
	if (!tasks || !tasks.length) return ["没有需要看的会话。"];
	const lines = [
		[pad("NAME", 18), pad("STATE", 9), pad("KIND", 13), pad("SINCE", 10), pad("BLOCKS", 7), "CWD"].join(" "),
	];
	for (const t of tasks) {
		const since = t.blocker ? now - t.blocker.since : now - t.updatedAt;
		lines.push(
			[
				pad(t.name, 18),
				pad(t.state, 9),
				pad(t.blocker?.kind || "-", 13),
				pad(fmtDur(since), 10),
				pad((t.blocks || []).length, 7),
				t.cwd || "-",
			].join(" "),
		);
	}
	return lines;
}
