// 全部配置来自环境变量。没有任何配置文件，也没有任何落盘路径。
export const HOST = process.env.SUPERVISOR_HOST || "127.0.0.1";
export const PORT = Number(process.env.SUPERVISOR_PORT || 7788);

/** 工具卡住阈值：tool_execution_start 后多久没有 end 就报问题 */
export const HUNG_MS = Number(process.env.SUPERVISOR_HUNG_MS || 120_000);
/** 调度循环间隔 */
export const TICK_MS = Number(process.env.SUPERVISOR_TICK_MS || 5_000);

/** 纳入管理的会话白名单：逗号分隔。空 = 全部纳入 */
export const MANAGED = String(process.env.SUPERVISOR_MANAGED || "")
	.split(",")
	.map((s) => s.trim())
	.filter(Boolean);

/** 调度台自己的地址，CLI 用来下发命令 */
export const SELF_URL = process.env.SUPERVISOR_URL || `http://${HOST}:${PORT}`;
