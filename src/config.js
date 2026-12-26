// 全部配置来自环境变量。没有任何配置文件，也没有任何落盘路径。
export const HOST = process.env.SUPERVISOR_HOST || "127.0.0.1";
export const PORT = Number(process.env.SUPERVISOR_PORT || 7788);

/** 工具卡住阈值：tool_execution_start 后多久没有 tool_end 就报问题（默认 5 分钟） */
export const HUNG_MS = Number(process.env.SUPERVISOR_HUNG_MS || 300_000);

/** 调度台自己的地址，CLI 用来下发命令 */
export const SELF_URL = process.env.SUPERVISOR_URL || `http://${HOST}:${PORT}`;

/** watch 的等待秒数：默认 20，夹在 0..300 之间。 */
export const clampWait = (value) => {
	const n = Number(value ?? 20);
	if (!Number.isFinite(n)) return 20;
	return Math.min(Math.max(n, 0), 300);
};
