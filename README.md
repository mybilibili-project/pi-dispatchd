# pi-supervisor

> 监控 pi 会话，发现问题就报给监工。**只记账，不动手。**

单机、只管 pi、不组网、不入侵。

## 四条铁律

1. **插件只上报**。不往会话里塞消息、不改请求。
2. **调度台只记账**。发现问题只写台账，永远不自动处置。
3. **只有监工能下令中止**。用 CLI，一条命令杀一个会话。
4. **区分什么该落盘**。台账和问题队列是易失状态 → 内存。

## 场景清单

场景是唯一的一等公民：每个场景声明「怎么触发 / 要什么材料 / 监工能用哪些命令」。
加新场景 = `src/scenarios/` 加一个文件 + 注册表一行。

| 场景 | 触发 | 判定 | 监工可用 |
|---|---|---|---|
| `tool-stuck` 工具卡住 | **事件武装的截止时间**（`tool_execution_start` 挂一个，`tool_execution_end` 取消） | 工具超过 `HUNG_MS`（默认 **5 分钟**）没结束 | `abort` / `keep` |
| `round-review` 回合结束 | **事件**（`agent_settled`：模型真停了，控制权交还） | 有登记目标就每回合问一次 | `continue "指令"` / `done` / `abort` |

没有任何轮询：
- 卡死靠**事件武装的一次性截止时间**（工具开始时挂一个，结束时取消）
- 命令靠**常驻 SSE 连接**往下推（调度台有令就推，扩展不取）
- 监工的 `watch` 是一次**阻塞等待**，有异常才返回
空闲时一个定时器都没有。

台账记录格式：

```
pi-01a28d3b   tool-stuck    工具 bash 已运行 320s 未结束
pi-01a28d3b   round-review  第 3 回合结束，等监工判断是否继续
```

会话退出时插件会上报 `bye` → 台账标记 `exited`，不会留下"看起来还在跑"的死会话。
重复上报会被去重（同一个工具调用 / 同一回合只记一次）。

## 目标交给监工（/supervise）

目标不常驻模型上下文——它存在**监工台账**里：

```
/supervise <终极目标>      目标写进台账，之后每个回合结束都由监工判断是否继续
/supervise off            退出监管
```

每个回合结束，监工只拿到两样东西：**目标 + agent 的最后一条消息**。
它决定：`continue "下一步做什么"`（插件只注入这一句，不重发目标全文）/ `done` / `abort`。

这就是把「模型自己判断完没完」换成「监工判断」，同时不再每回合重灌一大段目标。

## 快速开始

```bash
node src/index.js serve      # 起调度台（默认 127.0.0.1:7788）
node src/index.js status     # 全部会话
node src/index.js blocked    # 只看有问题的
node src/index.js review pi-01a28d3b   # 给监工看的材料
```

## CLI

| 命令 | 作用 |
|---|---|
| `status` | 全部会话 |
| `blocked` | 只看有问题的 |
| `watch` | **一直等**到有新问题才返回（一次请求 = 一次等待）；`watch 0` 看现状 |
| `review <name>` | 问题详情 + 可用命令 |
| `abort <name> "原因"` | **中止**：杀进程树；空闲会话则只终止监管 |
| `keep <name> "原因"` | 放过工具卡住 |
| `continue <name> "指令"` | **让模型继续**：只注入这一句 |
| `done <name>` | 确认目标完成，解除监管 |
| `serve` | 起守护进程 |

## 监工

监工是一个普通 pi 会话，用 CLI 当工具：

```bash
pi-supervisor watch            # 1. 挂着等（没异常就一直等，不空转）
pi-supervisor review <name>    # 2. 拿材料（含会话文件）
pi-supervisor abort <name>     # 3a. 中止
pi-supervisor keep <name> "原因"   # 3b. 放过
```

提示词见 [docs/overseer-prompt.md](docs/overseer-prompt.md)，协议见 [docs/SUPERVISOR.md](docs/SUPERVISOR.md)。

## pi 扩展

```bash
cp -r plugins/pi/pi-supervisor ~/.pi/agent/extensions/pi-supervisor
```

它做三件事：**上报事件**、**执行 abort**、**执行 continue（注入监工给的一句指令）**。

只有被显式登记的会话才归监工管，登记之外的会话行为和以前完全一样。

认名：`SUPERVISOR_NAME` 优先，没设就用会话 id 派生 `pi-<前8位>`。
`SUPERVISOR_SELF` 指定的监工会话免检。

## 配置

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `SUPERVISOR_HUNG_MS` | `300000` | 工具卡住阈值（5 分钟） |
| `SUPERVISOR_PORT` | `7788` | 监听端口 |

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/report` | 扩展上报（只写台账） |
| GET | `/api/tasks` | 全量台账 |
| GET | `/api/tasks/:name` | 单任务 |
| POST | `/api/tasks/:name/abort` | 中止（杀进程树） |
| POST | `/api/tasks/:name/continue` | 让模型继续，带一句指令 |
| POST | `/api/tasks/:name/done` | 确认目标完成，解除监管 |
| POST | `/api/tasks/:name/judge` | 记 keep（放过工具卡住） |
| GET | `/api/anomalies?wait=&peek=` | 问题长轮询（取走即清；`peek=1` 只看不取） |
| GET | `/api/stream?name=` | **命令通道**：常驻 SSE，有命令就往下推 |
| GET | `/api/commands?name=` | 调试用：手动取一次命令队列（claim-on-return） |
| GET | `/healthz` | 健康检查 |

## 测试

```bash
npm test              # 168 个用例
```

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来，旧代码在
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/pi-supervisor/tree/legacy/mybilibili-web) 分支。

## 历史

- `v0.3.0` 曾含 claude/codex/opencode/dsh 四家适配器
- `v1.2.x` 曾有过自动 abort / 自动催办 / 超时兜底，全部撤销
- `v2.0.0` 起：只记账，杀不杀由监工决定
- `v2.2.0` 起：问题清单标准化，只剩「工具卡住」一种
