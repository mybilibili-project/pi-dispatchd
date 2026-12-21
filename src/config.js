import path from "node:path";

export const DATA_DIR = process.env.DISPATCHD_DATA || path.join(process.cwd(), "data");
export const HOST = process.env.DISPATCHD_HOST || "127.0.0.1";
export const PORT = Number(process.env.DISPATCHD_PORT || 7788);

/** 工具挂死阈值：tool_execution_start 后多久没有 end 判定 hung */
export const HUNG_MS = Number(process.env.DISPATCHD_HUNG_MS || 120_000);
/** 整轮停滞阈值：多久没有任何事件判定 stuck */
export const STALE_MS = Number(process.env.DISPATCHD_STALE_MS || 600_000);
/** semantic 阻塞挂多久后自动 nudge 一次 */
export const NUDGE_MS = Number(process.env.DISPATCHD_NUDGE_MS || 120_000);
/** 调度循环间隔 */
export const TICK_MS = Number(process.env.DISPATCHD_TICK_MS || 5_000);

/** agentlink relay 地址；用于跨 agent 派活（暂未启用） */
export const AGENTLINK_URL = process.env.DISPATCHD_AGENTLINK || "http://127.0.0.1:7777";

/** 调度台自己的地址，CLI 用来下发命令 */
export const SELF_URL = process.env.DISPATCHD_URL || `http://${HOST}:${PORT}`;
