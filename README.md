# pi-dispatchd

> pi 的本机调度员 —— 记录每个 pi 会话在干什么、有没有卡住。**只记账，不动手。**

**单机、只管 pi、不组网、不入侵。** 杀不杀由监工（或人）用 CLI 决定。

设计见 [DESIGN.md](DESIGN.md)。

## 三条铁律

1. **插件只上报**。不往会话里塞消息、不改请求、不替 agent 做决定。
2. **调度台只记账**。检测到卡住只写台账，永远不自动 abort、不自动催。
3. **只有监工能下令中止**。用 CLI，一条命令杀一个会话。

没配任何东西 = 什么都不做，只记录。

## 快速开始

```bash
node src/index.js serve      # 起调度台（默认 127.0.0.1:7788）
node src/index.js status     # 全部会话
node src/index.js blocked    # 只看卡住的
node src/index.js review pi-01a28d3b   # 给监工看的材料
```

## CLI

| 命令 | 作用 |
|---|---|
| `status` | 全部会话表格 |
| `watch [秒]` | **等新异常**（长轮询，监工主循环用） |
| `blocked` | 只看 blocked |
| `list` | 全量 JSON |
| `show <name>` | 单任务 JSON |
| `review <name>` | 审查材料（会话文件、历史、可用命令） |
| `abort <name>` | **中止**：下发 abort，杀进程树 |
| `keep <name> "原因"` | 放过，记结论 |
| `notify <name> "原因"` | 通知人，不中止 |
| `tick` | 手动跑一次判定 |
| `serve` | 起守护进程 |

## 它怎么判断「可疑」

| 类型 | 判定 |
|---|---|
| `hung` | `tool_execution_start` 后超 `HUNG_MS` 没有 `tool_execution_end` |
| `stuck` | 整轮超 `STALE_MS` 没有任何事件 |

**它只标记，不处置。** 台账里出现 `blocked` 就是全部动作。

## 监工

监工是一个普通 pi 会话，用 CLI 当工具。流程：

```bash
pi-dispatchd blocked              # 1. 看谁卡了
pi-dispatchd review pi-01a28d3b   # 2. 拿材料（含 sessionFile）
# 3. 读会话文件，判断是真卡死还是长命令
pi-dispatchd abort pi-01a28d3b    # 4a. 中止
pi-dispatchd keep pi-01a28d3b "构建慢，正常"   # 4b. 放过
```

监工提示词见 [docs/overseer-prompt.md](docs/overseer-prompt.md)，协议见 [docs/SUPERVISOR.md](docs/SUPERVISOR.md)。

## pi 扩展

```bash
cp plugins/pi/agent-dispatchd.js ~/.pi/agent/extensions/pi-dispatchd.js
```

它只做两件事：**上报事件**、**执行 abort**。没有别的。

认名：`DISPATCHD_NAME` 优先，没设就用会话 id 派生 `pi-<前8位>`。

## 阈值

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `DISPATCHD_HUNG_MS` | `120000` | 工具挂死阈值（2 分钟） |
| `DISPATCHD_STALE_MS` | `600000` | 整轮停滞阈值（10 分钟） |
| `DISPATCHD_TICK_MS` | `5000` | 调度循环间隔 |
| `DISPATCHD_PORT` | `7788` | 监听端口 |
| `DISPATCHD_DATA` | `./data` | 台账目录 |
| `DISPATCHD_POLL_MS` | `3000` | 扩展轮询命令间隔 |

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/report` | 扩展上报事件（只写台账） |
| GET | `/api/anomalies?since=&wait=` | 异常长轮询（监工用） |
| GET | `/api/tasks` | 全量台账 |
| GET | `/api/tasks/:name` | 单任务 |
| POST | `/api/tasks/:name/abort` | 中止（CLI 调用） |
| POST | `/api/tasks/:name/judge` | 记 `keep` / `notify` |
| GET | `/api/commands?name=` | 扩展取命令（只有 abort） |
| GET | `/api/events` | SSE |
| GET | `/healthz` | 健康检查 |

## 测试

```bash
npm test              # 50 个用例
bash scripts/smoke.sh # 端到端：模拟挂死 → 标记 hung → 人工 abort
```

| 文件 | 覆盖 |
|---|---|
| `test/ingest.test.js` | 上报转台账、工具起停、settled 归 idle |
| `test/router.test.js` | `hung` / `stuck` 判定 |
| `test/supervisor.test.js` | 只记账不处置、review 材料、abort/keep/notify |
| `test/anomalies.test.js` | 异常序号、长轮询、游标 |
| `test/server.test.js` | HTTP API、坏 body、healthz |
| `test/commands.test.js` | 命令队列 |
| `test/store-sandbox.test.js` | 持久化、损坏恢复、原子写 |
| `test/plugin-pi.test.js` | 假 pi 扩展 → 真调度台 |
| `test/plugin-robustness.test.js` | 调度台没起 / 500 / stale ctx / 洪峰 |
| `test/helpers/` | `makeTempDir`、`bootDaemon`、`makeFakePi`（移植自 agentlink） |

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来。旧代码在
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/pi-dispatchd/tree/legacy/mybilibili-web) 分支。

## 历史

- `v0.3.0` 曾含 claude/codex/opencode/dsh 四家适配器
- `v1.2.x` 曾有过「自动 abort」「自动催办」「超时兜底」，全部撤销
- `v2.0.0` 起：只记账，杀不杀由监工用 CLI 决定
