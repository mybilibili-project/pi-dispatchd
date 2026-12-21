# pi-dispatchd

> pi 的本机调度员 —— 这台机器上所有 pi 会话，谁在干活、谁卡死、谁该派活。

**单机监管，只管 pi，不组网。** 跨机连接和多家 agent 互通是 [agentlink](https://github.com/shennian-playground/agentlink) 的事，这里不掺和。

设计见 [DESIGN.md](DESIGN.md)。

## 快速开始

```bash
node src/index.js serve                      # 起调度台（默认 127.0.0.1:7788）
node src/index.js status                     # 看台账
node src/index.js tasks                      # 全量 JSON
node src/index.js task <name>                # 单任务详情
node src/index.js tick                       # 手动跑一次判定
node src/index.js abort <name>               # 杀掉卡死的会话
node src/index.js answer <name> "用 A 方案"   # 人应答回流
```

pi 扩展：

```bash
cp plugins/pi/agent-dispatchd.js ~/.pi/agent/extensions/pi-dispatchd.js
DISPATCHD_NAME=pi-a pi
```

## 它怎么判断

| 阻塞类型 | 谁发现 | 判定 | 处置 |
|---|---|---|---|
| `human` | 扩展 | `ui_prompt_start` | 进「等你」队列 |
| `semantic` | 扩展 | `agent_settled` 时没有 `RESULT: DONE` | 超 `NUDGE_MS` 自动催一次 |
| `hung` | 调度台 | `tool_execution_start` 后超 `HUNG_MS` 无 `tool_execution_end` | 先问监工；没配监工或第 N 次则直接 `abort` |
| `stuck` | 调度台 | 整轮超 `STALE_MS` 无事件 | 标记 |

调度台只读台账，不轮询 pi。

## 监工：检测与判断分离

调度台自己不下「该不该杀」的结论。它只检测可疑，把材料递给一个**专门的 pi 会话**，由它读会话上下文后拍板。

```
检测（确定性）→ 问监工（LLM）→ 按结论执行
```

| 监工结论 | 调度台动作 |
|---|---|
| `abort` | 下发 `abort`，杀进程树 |
| `keep` | 放过；但记账，下次再卡就升级 |
| `notify` | 放过，留给人看 |

**累计怀疑**：第 1 次卡住问监工，监工说 `keep`；第 2 次卡住不再问，直接 `abort`。历史存在台账的 `blocks` 里。

**超时兜底**：问出去 `JUDGE_TIMEOUT_MS` 内没回，调度台自己 abort。没配监工则回退到直接 abort。

启动监工（一个普通 pi 会话）：

```bash
DISPATCHD_NAME=pi-overseer pi
# 调度台侧：DISPATCHD_SUPERVISOR=pi-overseer
```

监工提示词见 [docs/overseer-prompt.md](docs/overseer-prompt.md)，协议见 [docs/SUPERVISOR.md](docs/SUPERVISOR.md)。

## 执行权：命令通道

调度台 → pi 只有一条路：命令队列，扩展常驻轮询 `/api/commands` 取走。

| 命令 | 触发 | 扩展动作 |
|---|---|---|
| `abort` | `pi-dispatchd abort <name>` 或检测到 `hung` | `ctx.abort()`，杀进程树 |
| `nudge` | `pi-dispatchd answer <name> "..."` 或 `semantic` 超时 | `pi.sendMessage(..., { triggerTurn, followUp })` |

没有这条通道，调度员就只是个看板。

## 阈值

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `DISPATCHD_HUNG_MS` | `120000` | 工具挂死阈值（2 分钟） |
| `DISPATCHD_STALE_MS` | `600000` | 整轮停滞阈值（10 分钟） |
| `DISPATCHD_NUDGE_MS` | `120000` | semantic 阻塞多久后自动催 |
| `DISPATCHD_AUTO_ABORT` | `1` | 检测到 hung 是否自动 abort；设 `0` 只标记不杀 |
| `DISPATCHD_SUPERVISOR` | 空 | 监工会话的名字；设了才走「先问监工」 |
| `DISPATCHD_ESCALATE_AFTER` | `2` | 同一会话第几次阻塞后不再问监工 |
| `DISPATCHD_JUDGE_TIMEOUT_MS` | `60000` | 等监工回复的超时 |
| `DISPATCHD_BLOCK_WINDOW_MS` | `3600000` | 累计怀疑的统计窗口 |
| `DISPATCHD_TICK_MS` | `5000` | 调度循环间隔 |
| `DISPATCHD_PORT` | `7788` | 监听端口 |
| `DISPATCHD_DATA` | `./data` | 台账目录 |
| `DISPATCHD_POLL_MS` | `3000` | 扩展轮询命令通道间隔 |

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/report` | pi 扩展上报事件 |
| GET | `/api/tasks` | 全量台账 |
| GET | `/api/tasks/:name` | 单任务 |
| POST | `/api/tasks/:name/abort` | 下发 abort |
| POST | `/api/tasks/:name/answer` | 人应答 → nudge |
| POST | `/api/review` | 监工回结论（abort/keep/notify） |
| GET | `/api/commands?name=` | 扩展取命令 |
| GET | `/api/events` | SSE |
| GET | `/healthz` | 健康检查 |

## 测试

```bash
npm test              # 61 个用例
bash scripts/smoke.sh # 端到端：挂死 → 标记 hung → abort → answer → nudge
```

测试框架照搬 `agentlink`：每个用例一个临时目录 + 随机端口，零真 pi、零真 token、零会话文件。

| 文件 | 覆盖 |
|---|---|
| `test/ingest.test.js` | 上报转台账、`RESULT:` 解析、三类状态 |
| `test/router.test.js` | `hung` / `stuck` 判定、`attempts` 不虚增 |
| `test/router-nudge.test.js` | `semantic` 超时自动催、只催一次、`hung` 不催 |
| `test/router-abort.test.js` | `hung` 自动 abort、只下一次、可关 |
| `test/supervisor.test.js` | 问监工、keep/abort、超时兜底、累计升级、`/api/review` |
| `test/server.test.js` | HTTP API、坏 body、healthz |
| `test/server-answer.test.js` | 人应答回流、空 body、未知任务 |
| `test/commands.test.js` | 命令队列 push/drain/隔离 |
| `test/store-sandbox.test.js` | 持久化、损坏恢复、原子写、事件 |
| `test/plugin-pi.test.js` | 假 pi 扩展 → 真调度台，事件全链路 |
| `test/plugin-robustness.test.js` | 调度台没起 / 返回 500 / stale ctx / idle / 事件洪峰 |
| `test/helpers/` | `makeTempDir`、`bootDaemon`、`makeFakePi`（移植自 agentlink） |

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来。旧代码完整封存于
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/pi-dispatchd/tree/legacy/mybilibili-web) 分支。

## 历史

- `v0.3.0` 曾包含 claude / codex / opencode / dsh 四家适配器，v1.0.0 起废弃，只保留 pi。代码在 git 历史里。
