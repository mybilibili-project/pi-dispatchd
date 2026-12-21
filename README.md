# agent-dispatchd

> 全机 Agent 调度员 —— 这台机器上所有注册进系统的 agent，谁在干活、谁卡死、谁该派活。

设计与源码查证记录见 [DESIGN.md](DESIGN.md)。

## 快速开始

```bash
node src/index.js serve        # 起调度台（默认 127.0.0.1:7788）
node src/index.js status       # 看台账
node src/index.js tasks        # 全量 JSON
node src/index.js task <name>  # 单任务详情
node src/index.js tick         # 手动跑一次判定
```

pi 扩展：

```bash
cp plugins/pi/agent-dispatchd.js ~/.pi/agent/extensions/
DISPATCHD_NAME=pi-a pi          # 或写进环境变量
```

## 它怎么判断

| 阻塞类型 | 谁发现 | 判定 |
|---|---|---|
| `human` | 扩展 | `ui_prompt_start` 时标记 |
| `semantic` | 扩展 | `agent_settled` 时没有 `RESULT: DONE` |
| `hung` | 调度台 | `tool_execution_start` 后超过 `HUNG_MS` 没有 `tool_execution_end` |
| `stuck` | 调度台 | 整轮超过 `STALE_MS` 没有任何事件 |

调度台只读台账，不轮询 agent。

## 阈值

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `DISPATCHD_HUNG_MS` | `120000` | 工具挂死阈值（2 分钟） |
| `DISPATCHD_STALE_MS` | `600000` | 整轮停滞阈值（10 分钟） |
| `DISPATCHD_TICK_MS` | `5000` | 调度循环间隔 |
| `DISPATCHD_PORT` | `7788` | 监听端口 |
| `DISPATCHD_DATA` | `./data` | 台账目录 |

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/report` | agent 扩展上报事件 |
| GET | `/api/tasks` | 全量台账 |
| GET | `/api/tasks/:name` | 单任务 |
| POST | `/api/tasks/:name/abort` | 下发 abort（扩展在工具在飞时取走） |
| GET | `/api/commands?name=` | 扩展取命令 |
| GET | `/api/events` | SSE |
| GET | `/healthz` | 健康检查 |

## 测试

```bash
npm test              # 35 个用例
bash scripts/smoke.sh # 端到端：模拟工具挂死 → 标记 hung → 下发 abort
```

测试框架照搬 `agentlink`：每个用例一个临时目录 + 随机端口，零真 pi、零真 token、零会话文件。

| 文件 | 覆盖 |
|---|---|
| `test/ingest.test.js` | 上报转台账、`RESULT:` 解析、三类状态 |
| `test/router.test.js` | `hung` / `stuck` 判定、`attempts` 不虚增 |
| `test/server.test.js` | HTTP API、坏 body、healthz |
| `test/store-sandbox.test.js` | 持久化、损坏恢复、原子写、事件 |
| `test/plugin-pi.test.js` | 假 pi 扩展 → 真调度台，事件全链路 |
| `test/plugin-robustness.test.js` | 调度台没起 / 返回 500 / stale ctx / idle / 事件洪峰 |
| `test/helpers/` | `makeTempDir`、`bootDaemon`、`makeFakePi`（移植自 agentlink） |

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来。旧代码完整封存于
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/agent-dispatchd/tree/legacy/mybilibili-web) 分支：

- Vue 3 + Vite 仿 B 站前端，99 个文件
- 16 个 commit 历史完整保留
