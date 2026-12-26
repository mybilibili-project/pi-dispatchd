# pi-supervisor

> 监控 pi 会话，发现问题就报给监工。**只记账，不动手。**

单机、只管 pi、不组网、不入侵。

## 四条铁律

1. **插件只上报**。不往会话里塞消息、不改请求。
2. **调度台只记账**。发现问题只写台账，永远不自动处置。
3. **只有监工能下令中止**。用 CLI，一条命令杀一个会话。
4. **区分什么该落盘**。台账和问题队列是易失状态 → 内存；白名单是配置 → 落盘。

## 问题清单

目前只有 **一种**：

| 问题 | 判定 |
|---|---|
| `tool-stuck` 工具卡住 | 工具开始后超过 `HUNG_MS`（默认 2 分钟）没结束 |

台账记录格式固定，以后加新问题只往 `src/problems.js` 加一行：

```
pi-01a28d3b   tool-stuck   工具 bash 已运行 130s 未结束
```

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
| `watch [秒]` | 等新问题（长轮询，监工主循环用） |
| `review <name>` | 问题详情 + 可用命令 |
| `abort <name>` | **中止**：下发 abort，杀进程树 |
| `keep <name> "原因"` | 放过，记结论 |
| `serve` | 起守护进程 |

## 监工

监工是一个普通 pi 会话，用 CLI 当工具：

```bash
pi-supervisor watch            # 1. 等新问题
pi-supervisor review <name>    # 2. 拿材料（含会话文件）
pi-supervisor abort <name>     # 3a. 中止
pi-supervisor keep <name> "原因"   # 3b. 放过
```

提示词见 [docs/overseer-prompt.md](docs/overseer-prompt.md)，协议见 [docs/SUPERVISOR.md](docs/SUPERVISOR.md)。

## pi 扩展

```bash
cp -r plugins/pi/pi-supervisor ~/.pi/agent/extensions/pi-supervisor
```

它做两件事：**上报事件**、**执行 abort**。

只有被显式登记的会话才归监工管，登记之外的会话行为和以前完全一样。

认名：`SUPERVISOR_NAME` 优先，没设就用会话 id 派生 `pi-<前8位>`。
`SUPERVISOR_SELF` 指定的监工会话免检。

## 配置

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `SUPERVISOR_HUNG_MS` | `120000` | 工具卡住阈值 |
| `SUPERVISOR_TICK_MS` | `5000` | 调度循环间隔 |
| `SUPERVISOR_PORT` | `7788` | 监听端口 |
| `SUPERVISOR_POLL_MS` | `3000` | 扩展轮询命令间隔 |

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/report` | 扩展上报（只写台账） |
| GET | `/api/tasks` | 全量台账 |
| GET | `/api/tasks/:name` | 单任务 |
| POST | `/api/tasks/:name/abort` | 中止 |
| POST | `/api/tasks/:name/judge` | 记 keep |
| GET | `/api/anomalies?wait=&peek=` | 问题长轮询（取走即清；`peek=1` 只看不取） |
| GET | `/api/commands?name=` | 扩展取命令 |
| GET | `/healthz` | 健康检查 |

## 测试

```bash
npm test              # 49 个用例
```

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来，旧代码在
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/pi-supervisor/tree/legacy/mybilibili-web) 分支。

## 历史

- `v0.3.0` 曾含 claude/codex/opencode/dsh 四家适配器
- `v1.2.x` 曾有过自动 abort / 自动催办 / 超时兜底，全部撤销
- `v2.0.0` 起：只记账，杀不杀由监工决定
- `v2.2.0` 起：问题清单标准化，只剩「工具卡住」一种
