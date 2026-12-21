# agent-dispatchd

> 全机 Agent 调度员 —— 这台机器上所有注册进系统的 agent，谁在干活、谁卡死、谁该派活。
>
> **单机监管，不组网。** 跨机连接是 [agentlink](https://github.com/shennian-playground/agentlink) 的事，这里不掺和。

设计与源码查证记录见 [DESIGN.md](DESIGN.md)。

## 快速开始

```bash
node src/index.js serve                      # 起调度台（默认 127.0.0.1:7788）
node src/index.js status                     # 看台账
node src/index.js tasks                      # 全量 JSON
node src/index.js task <name>                # 单任务详情
node src/index.js tick                       # 手动跑一次判定
node src/index.js abort <name>               # 杀掉卡死的 agent
node src/index.js answer <name> "用 A 方案"   # 人应答回流
```

pi 扩展：

```bash
cp plugins/pi/agent-dispatchd.js ~/.pi/agent/extensions/
DISPATCHD_NAME=pi-a pi
```

## 它怎么判断

| 阻塞类型 | 谁发现 | 判定 | 处置 |
|---|---|---|---|
| `human` | 扩展 | `ui_prompt_start` | 进「等你」队列 |
| `semantic` | 扩展 | `agent_settled` 时没有 `RESULT: DONE` | 超 `NUDGE_MS` 自动催一次 |
| `hung` | 调度台 | `tool_execution_start` 后超 `HUNG_MS` 无 `tool_execution_end` | `abort` 杀进程树 |
| `stuck` | 调度台 | 整轮超 `STALE_MS` 无事件 | 标记 |

调度台只读台账，不轮询 agent。

## 执行权：命令通道

调度台 → agent 只有一条路：命令队列，扩展常驻轮询 `/api/commands` 取走。

| 命令 | 触发 | 扩展动作 |
|---|---|---|
| `abort` | `dispatchd abort <name>` 或检测到 `hung` | `ctx.abort()`，杀进程树 |
| `nudge` | `dispatchd answer <name> "..."` 或 `semantic` 超时 | `pi.sendMessage(..., { triggerTurn, followUp })` |

没有这条通道，调度员就只是个看板。

## 阈值

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `DISPATCHD_HUNG_MS` | `120000` | 工具挂死阈值（2 分钟） |
| `DISPATCHD_STALE_MS` | `600000` | 整轮停滞阈值（10 分钟） |
| `DISPATCHD_NUDGE_MS` | `120000` | semantic 阻塞多久后自动催 |
| `DISPATCHD_TICK_MS` | `5000` | 调度循环间隔 |
| `DISPATCHD_PORT` | `7788` | 监听端口 |
| `DISPATCHD_DATA` | `./data` | 台账目录 |
| `DISPATCHD_POLL_MS` | `3000` | 扩展轮询命令通道间隔 |

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/report` | agent 扩展上报事件 |
| GET | `/api/tasks` | 全量台账 |
| GET | `/api/tasks/:name` | 单任务 |
| POST | `/api/tasks/:name/abort` | 下发 abort |
| POST | `/api/tasks/:name/answer` | 人应答 → nudge |
| GET | `/api/commands?name=` | 扩展取命令 |
| GET | `/api/events` | SSE |
| GET | `/healthz` | 健康检查 |

## 测试

```bash
npm test              # 46 个用例
bash scripts/smoke.sh # 端到端：挂死 → 标记 hung → abort → answer → nudge
```

测试框架照搬 `agentlink`：每个用例一个临时目录 + 随机端口，零真 pi、零真 token、零会话文件。

| 文件 | 覆盖 |
|---|---|
| `test/ingest.test.js` | 上报转台账、`RESULT:` 解析、三类状态 |
| `test/router.test.js` | `hung` / `stuck` 判定、`attempts` 不虚增 |
| `test/router-nudge.test.js` | `semantic` 超时自动催、只催一次、`hung` 不催 |
| `test/server.test.js` | HTTP API、坏 body、healthz |
| `test/server-answer.test.js` | 人应答回流、空 body、未知任务 |
| `test/commands.test.js` | 命令队列 push/drain/隔离 |
| `test/store-sandbox.test.js` | 持久化、损坏恢复、原子写、事件 |
| `test/plugin-pi.test.js` | 假 pi 扩展 → 真调度台，事件全链路 |
| `test/plugin-robustness.test.js` | 调度台没起 / 返回 500 / stale ctx / idle / 事件洪峰 |
| `test/helpers/` | `makeTempDir`、`bootDaemon`、`makeFakePi`（移植自 agentlink） |

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来。旧代码完整封存于
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/agent-dispatchd/tree/legacy/mybilibili-web) 分支：

- Vue 3 + Vite 仿 B 站前端，99 个文件
- 16 个 commit 历史完整保留
