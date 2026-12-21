import path from "node:path";

export const DATA_DIR = process.env.DISPATCHD_DATA || path.join(process.cwd(), "data");
export const HOST = process.env.DISPATCHD_HOST || "127.0.0.1";
export const PORT = Number(process.env.DISPATCHD_PORT || 7788);

/** 工具挂死阈值：tool_execution_start 后多久没有 end 判定 hung */
export const HUNG_MS = Number(process.env.DISPATCHD_HUNG_MS || 120_000);
/** 整轮停滞阈值：多久没有任何事件判定 stuck */
export const STALE_MS = Number(process.env.DISPATCHD_STALE_MS || 600_000);
/** 检测到 hung 时是否自动下发 abort（默认开） */
export const AUTO_ABORT = process.env.DISPATCHD_AUTO_ABORT !== "0";

/** 监工会话的名字；设了才走「先问监工」流程，不设则 hung 直接 abort */
export const SUPERVISOR = process.env.DISPATCHD_SUPERVISOR || "";

/** 同一会话阻塞几次后不再问监工，直接中止 */
export const ESCALATE_AFTER = Number(process.env.DISPATCHD_ESCALATE_AFTER || 2);

/** 问监工后等多久还没回，就自己中止 */
export const JUDGE_TIMEOUT_MS = Number(process.env.DISPATCHD_JUDGE_TIMEOUT_MS || 60_000);

/** 累计怀疑的统计窗口 */
export const BLOCK_WINDOW_MS = Number(process.env.DISPATCHD_BLOCK_WINDOW_MS || 3_600_000);

/** semantic 阻塞挂多久后自动 nudge 一次 */
export const NUDGE_MS = Number(process.env.DISPATCHD_NUDGE_MS || 120_000);
/** 调度循环间隔 */
export const TICK_MS = Number(process.env.DISPATCHD_TICK_MS || 5_000);

/** 调度台自己的地址，CLI 用来下发命令 */
export const SELF_URL = process.env.DISPATCHD_URL || `http://${HOST}:${PORT}`;
