# 设计：全机 Agent 调度员

> 状态：v2.5（2026-12-26）。仓库 `pi-supervisor`。**只管 pi，其他适配器已废弃；goal 模式已删除。**
> 本文记录已确认的定位、边界、架构，以及 pi 源码里查证过的计时器事实。

---

## 0. 边界：只做本机

**单机监管，不组网。**

| | agentlink | pi-supervisor |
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
| **判** | 超时 / 无进展 → `blocked` | 调度员侧计时 |
| **派** | 按阻塞类型路由：人 / 别的 agent / 直接杀 | `abort` / `send_message` |

**关键：执行权只给监工。** 调度台没有执行权，它只记账。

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
| ~~`semantic`~~ | 已删除（普通会话不输出 `RESULT:`，是噪音） | — |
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

**决定：`pi-supervisor`** —— `agent` 前缀 + 调度员直译，`d` 后缀表示常驻。

- 用连字符而非 `agentsupervisor`，后者会把 `supervisor` 挤得难以辨认
- 归类用 GitHub topic（`agent`、`dispatcher`、`supervisor`），不额外占名字

否决：

- 裸 `supervisor` —— 用户要求保留 `agent` 前缀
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
| `src/store.js` | 台账，纯内存（不落盘） |
| `src/ingest.js` | 上报 → 台账（只记事实） |
| `src/router.js` | 判定 tool-stuck，写回台账 |
| `src/server.js` | HTTP API + abort 命令通道 |
| `src/index.js` | CLI：serve / status / blocked / watch / review / abort / keep |
| `plugins/pi/pi-supervisor/index.ts` | pi 扩展：上报；工具在飞时轮询 abort |

验证：

- `npm test` —— 49 个用例通过

已删除：

- 白名单 / `settings.js` / `~/.pi-supervisor/config.json`（默认全部纳入）
- `notify` 命令（和 keep 行为完全相同，并不通知任何人）
- `tick` / `/api/tick`（判定本来就每 5 秒自动跑）
- `/api/events` SSE（无消费者）
- `list` / `show`（和 `status` / `review` 重叠）
- 人应答回流（`POST /api/tasks/:name/answer`）
- 侧车适配器残留：`hello` / `external` 分支

未做：

- 面板
- 轮次监管（`turn_start` / `turn_end` 上报 + `no-progress` / `flapping` 判定）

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
| `abort` | `pi-supervisor abort <name>`（监工下令） | `ctx.abort()`（stale ctx 时静默忽略） |

要点：

- **轮询必须常驻**。这是 `abort` 唯一能到达进程内的路径。

未做：

- 跨 agent 派活（本机内换 owner，走同一条命令通道；不引入 relay）
- 面板

## 11. 只做 pi（v1.0 决定）

v0.3.0 曾抄入 claude / codex / opencode / dsh 四家适配器，v1.0 起全部废弃：

| 为什么废 | 说明 |
|---|---|
| 只有 pi 有完整事件源 | 侧车适配器看不到 agent 内部事件，只能投递，不能判 hung、不能 abort |
| abort 是核心能力 | `ctx.abort()` 必须在拥有会话的进程内调用，侧车做不到 |
| 边界要清楚 | 本机监管 + 单 agent 类型，才可能把「卡死」判准 |

废弃的代码在 git 历史里（`v0.3.0` tag），要恢复随时可以。

只做 pi 的代价与收益：

- 代价：管不到 claude/codex/opencode/dsh
- 收益：工具级事件全量可见、abort 真能杀、判定不靠猜

## 12. 什么落盘，什么不落盘（v2.3）

一句话：**易失的状态进内存，要跨重启的配置落盘。**

| 内容 | 性质 | 存在哪 |
|---|---|---|
| 台账 `tasks`（会话状态、工具、问题历史） | 易失状态 | 内存 Map |
| 问题队列 `anomalies` | 易失状态 | 内存数组，取走即清 |
| 命令队列 `commands` | 易失状态 | 内存 Map |
| 监工游标 | 不需要了 | 取走即清，无需游标 |
| 白名单 `managed` | **配置** | `~/.pi-supervisor/config.json` |
| 端口 / 阈值 | 配置 | 环境变量（不写文件） |

为什么台账不能落盘：

1. **状态是易失的。** 会话关了、进程重启了，台账里的旧状态就不再成立。落盘等于把过期快照当事实读回来——之前 `status` 里那条 27 分钟前的 `running` 就是这么来的。
2. **写入太频繁。** 每个事件一次 tmp+rename，纯浪费。

为什么白名单必须落盘：它是「哪些会话归我管」的长期决定，重启就丢等于每次都要重设。

实现：

- `src/settings.js` —— 配置读写，原子写（tmp + rename），`file: null` 时纯内存（测试用）
- `src/store.js` —— 只存台账；白名单三个方法委托给 settings
- CLI 全部走 HTTP，不自己读文件

代价：重启后 `blocks` 历史清空。调度台不用它做判定（只当证据给监工看），丢了不影响功能。
