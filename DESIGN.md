# 设计：全机 Agent 调度员

> 状态：设计阶段（2026-12-21）。仓库 `agent-dispatchd`。
> 本文记录已确认的定位、边界、架构，以及 pi 源码里查证过的计时器事实。

---

## 0. 边界：只做本机

**单机监管，不组网。**

| | agentlink | agent-dispatchd |
|---|---|---|
| 定位 | link —— 连接器，可组网、跨网 | 本机监管 |
| 地址 | `node/name` 跨机 | 纯 `name`，不出本机 |
| 传输 | relay + 待投队列 + 跨机 Go 中转 | 无 relay，只有本机 HTTP（绑 127.0.0.1） |
| 鉴权 | 集群共享密钥 | 无（只监听回环） |
| 能力 | 传话，尽力而为 | 控制，进程内生效 |

明确不做：

- 跨机地址、集群密钥、远程桥
- 在线 / 心跳 / 未读集（agentlink 已废弃，不复活）
- 调度员之间互相发现

**可以抄 agentlink 的代码，但不抄它的拓扑。** 抄：测试沙箱、插件注入实现（claude hooks / codex queue / opencode server / dsh rpc）、原子写、面板结构。不抄：relay、`node/` 前缀、跨机语义。

---

## 1. 定位

**不是守卫，是调度员。**

- 守卫：看住一个卡住的东西，告诉你它卡了。
- 调度员：这台机器上所有注册进系统的 agent，谁在干活、谁卡死、谁该派活，一屏看全，一直跑。

终局能力三件事：

| | 做什么 | 靠什么 |
|---|---|---|
| **收** | 所有 agent 的事件汇成一本台账 | 事件推送 |
| **判** | 超时 / 无进展 / 无 `RESULT:` → `blocked` | 调度员侧计时 |
| **派** | 按阻塞类型路由：人 / 别的 agent / 直接杀 | `abort` / `send_message` |

**关键：调度员必须有执行权。** 没有 abort / nudge 的调度员只是个看板。

---

## 2. 不做的事

| 不做 | 理由 |
|---|---|
| 轮询 agent 心跳 | `agentlink` 已把"在线/离线/心跳/未读集/read"整体废除，端点返回 410。理由是制造假在线状态。 |
| 读会话文件 | 单写者原则（agentlink P5）。调度员不碰别人的 `sessionFile`。 |
| 靠模型自述判断 | 模型无法自证卡死。卡在 `await` 里时它只会回"我在干活"。 |

---

## 3. 架构：推拉分离

```
agent 进程 ──事件──▶ 台账（一个 json） ◀──轮询── 调度员
                        │
                        └─ 超过 T 秒无更新 → 标记 stuck
```

- **Agent 推（零轮询）**：`tool_execution_start/end`、`agent_settled`、`ui_prompt_start` → 台账。事件驱动，不花 token。
- **调度员拉（O(1)）**：只轮询本地台账一个文件。超时判断在调度员侧做，不在 agent 侧。
- **"抽取"的对象从 N 个 agent 变成 1 个台账。** 这样才可能"一直跑"。

项目维度不用 agent 上报：复用 agentlink session 的 `cwd` 字段自动分组。
注册表复用 agentlink 的 `names.json`，不另起一份。

---

## 4. 三类阻塞

| kind | 谁发现 | 处置 |
|---|---|---|
| `human` | `ui_prompt_start` / `ui_prompt_end` | 问你 |
| `semantic` | `agent_settled` 没出 `RESULT: DONE` | `continue: true` 逼一轮 |
| `hung` | `tool_execution_start` 后 T 秒无 `tool_execution_end` | `ctx.abort()` 杀进程树 |

三行进**同一张表、同一面阻塞墙**。区别只在谁来发现、怎么杀。

`hung` 是最恶劣的一种：`agent_settled` 不触发、`ui_prompt_start` 不触发、agent 自己都不知道自己被卡了。只能靠外部看门狗。

---

## 5. pi 的计时器：三层，别混

### 5.1 内核只在结束时给时间

`packages/coding-agent/src/core/extensions/types.ts:1116`：

```ts
export interface ToolExecutionStartEvent {
	type: "tool_execution_start";
	toolCallId: string;
	toolName: string;
	args: any;
	parentToolCallId?: string;
}
```

**没有时间戳。**

`:1143`：

```ts
export interface ToolExecutionEndEvent {
	...
	/** Milliseconds `execute()` took, measured with a monotonic clock; absent when the tool did not run. */
	durationMs?: number;
}
```

结论：**挂死的工具永远不会有 `tool_execution_end`。** 看门狗判的是"这个 `toolCallId` 在 map 里超过 T 秒还没被删"，不是"durationMs 很大"。

### 5.2 TUI 秒表是渲染层自己记的

`packages/coding-agent/src/core/tools/render-utils.ts:133`：

```ts
export function startToolTimer(context) {
	if (context.executionStarted && state.startedAt === undefined) {
		state.startedAt = Date.now();   // 渲染层自己打的点
	}
}
```

`:148`：`setInterval(() => context.invalidate(), 1000)`，运行中显示 `Elapsed 4.2s`，结束显示 `Took 4.2s`。

### 5.3 pi-web 的秒表是服务端补的

pi-web 编译产物（`.next/static/chunks/app/page-*.js`）：

```js
if ("tool_execution_start" === t.type) {
  return i.set(r, { startedAt: n - (nX(t.elapsedMs) ?? 0) }), i
}
```

`elapsedMs` **不在 pi 内核里**（grep 全 `packages/` 只有登录动画有同名变量），是 pi-web 服务端自己补的，为了刷新/重连后秒表不错乱。

---

## 6. 看门狗

```js
const startedAt = new Map()
pi.on("tool_execution_start", (e) => startedAt.set(e.toolCallId, performance.now()))
pi.on("tool_execution_end",   (e) => startedAt.delete(e.toolCallId))
// 定时检查：now - startedAt > T 且 id 仍在 map 里 → hung
```

成本一行。pi-web 已证明这个模式可行——它就是靠 `startedAt` + 每秒重绘在浏览器里显示 `Elapsed`。

---

## 7. 命名

**决定：`agent-dispatchd`** —— `agent` 前缀 + 调度员直译，`d` 后缀表示常驻。

- 用连字符而非 `agentdispatchd`，后者会把 `dispatchd` 挤得难以辨认
- 归类用 GitHub topic（`agent`、`dispatcher`、`supervisor`），不额外占名字

否决：

- 裸 `dispatchd` —— 用户要求保留 `agent` 前缀
- `stallguard` —— 说小了，那是 v1 的名字，不是终局
- `conductor` —— 和 Netflix Conductor 撞名

## 8. 参考

- `agentlink`（shennian-playground）—— 名字目录、待投队列、插件注入、面板，传输层直接复用
- `agentline`（mybilibili-project）—— 仓库改造范式：旧代码进 `legacy/*` 分支，master 留新项目
- `pi-retry-kit`（chentianxiong123）—— 失败分类"只信数字状态码不信文本"；`activeCtx` 模式（闭包不捕获 ctx，防 stale ctx 崩溃）
- pi 源码 `/mnt/shared/ref-project/agent/pi-agent` —— 事件类型、扩展钩子、计时器

## 9. 实现状态（v0.1，2026-12-21）

已落地：

| 文件 | 职责 |
|---|---|
| `src/store.js` | 台账，单文件原子写（tmp + rename） |
| `src/ingest.js` | 上报 → 台账，含 `RESULT:` 解析 |
| `src/router.js` | 判定 hung / stuck，写回台账 |
| `src/server.js` | HTTP API + SSE + abort 命令通道 |
| `src/index.js` | CLI：serve / status / tasks / task / tick |
| `plugins/pi/agent-dispatchd.js` | pi 扩展：上报；工具在飞时轮询 abort |

验证：

- `npm test` —— 18 个用例通过（ingest / router / server）
- `bash scripts/smoke.sh` —— 端到端复现截图里 `sleep 1; grep` 挂死场景，标记 `hung`，下发 `abort`

未做：

- 面板
- 跨 agent 适配器（claude / codex / dsh / opencode）
- 人应答回流（`human` 阻塞目前只记录，不推给人）
- 自动 nudge（`semantic` 阻塞目前只记录，不触发 `continue: true`）

### 测试框架（移植自 agentlink）

不自己发明沙箱，直接搬 `agentlink/test/helpers` 的套路：

| helper | 作用 |
|---|---|
| `makeTempDir(prefix)` | 每个用例一个临时目录，进程退出递归清理 |
| `bootDaemon()` | 临时目录 + Store + server + router，绑 `0` 由内核挑端口，可选自动 tick |
| `makeFakePi()` | 假 `ExtensionAPI`：只实现 `on`，记录 `ctx.abort()` 调用，可注入 idle / stale ctx |

原则（与 agentlink 一致）：

- **零真 pi、零真 token、零会话文件**——假扩展对象记录调用，不碰真实会话
- **动态端口**，不用 `Math.random()` 撞车
- **可注入故障**：调度台没起、返回 500、`ctx.abort()` 抛 stale ctx、事件洪峰

当前 35 个用例，覆盖：ingest / router / server / store 沙箱 / pi 扩展全链路 / 扩展鲁棒性。

## 10. 命令通道与派活（v0.2）

调度台 → agent 只有一条路：命令队列。扩展常驻轮询 `/api/commands?name=` 取走，
调度台从不主动连 agent（不写会话文件、不建反向连接）。

| 命令 | 触发 | 扩展动作 |
|---|---|---|
| `abort` | `dispatchd abort <name>`，或 router 判 `hung` | `ctx.abort()`（stale ctx 时静默忽略） |
| `nudge` | `dispatchd answer <name> "..."`，或 `semantic` 阻塞超 `NUDGE_MS` | `pi.sendMessage(..., { triggerTurn, followUp })` |

要点：

- **轮询必须常驻**。工具在飞时它是唯一能下发 `abort` 的路径；agent 空闲时它是唯一能下发 `nudge` 的路径。
- **自动 nudge 只做一次**：`nudgedAt` 落账，避免每 tick 重复催。
- **`hung` 不走 nudge**：那是 `abort` 的事，催一个卡在 `await` 里的 agent 没有意义。
- 人应答走 `POST /api/tasks/:name/answer`，落到同一条命令通道，不另开一条路。

未做：

- 跨 agent 派活（本机内换 owner，走同一条命令通道；不引入 relay）
- 面板
- claude / codex / dsh / opencode 适配器

## 11. 适配器覆盖（v0.3）

四个侧车适配器抄自 `agentlink/plugins/`：投递机制原样保留，方向反过来。

| agent | 事件源 | abort | nudge |
|---|---|---|---|
| pi | 进程内扩展，全量 | ✅ `ctx.abort()` | ✅ `pi.sendMessage` |
| claude | 命令 hook（5 个事件） | ❌ | ✅ Stop 返回 `decision:"block"` |
| codex | 无 | ❌ | ✅ `codex queue --thread --message` |
| opencode | 无 | ❌ | ✅ `POST /api/session/{id}/prompt` |
| dsh | 无 | ❌ | ✅ JSON-RPC `session/prompt` |

要点：

- **侧车只有投递能力**。codex / opencode / dsh 的桥看不到 agent 内部事件，所以它们用 `event:"hello"` 注册为 `external: true`，router 对它们跳过 `stuck` 判定。不假装能看见。
- **abort 只有 pi 能做**。`ctx.abort()` 必须在拥有会话的进程内调用；侧车只能投递，不能杀。
- **claude 的 Stop 就是 `continue: true`**。hook 返回 `{decision:"block", reason}` 等价于 pi 的 `agent_before_settle` + `continue: true`。`stop_hook_active` 防死循环。

未做：

- 面板
- 侧车的事件源（要等 codex/opencode/dsh 各自暴露 hook 或事件流）
- 跨机（明确不做，见 §0）
