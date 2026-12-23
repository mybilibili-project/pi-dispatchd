# pi-dispatchd

> 监控 pi 会话，发现问题就报给监工。**只记账，不动手。**

单机、只管 pi、不组网、不入侵。

## 三条铁律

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

## 纳入管理

**默认全部纳入。** 一旦设置白名单，就只有名单里的会话会被记录。

```bash
pi-dispatchd managed              # 看名单
pi-dispatchd manage pi-01a28d3b   # 加一个
pi-dispatchd unmanage pi-01a28d3b # 去掉
```

白名单是**配置**，落盘，重启还在：

```
~/.pi-dispatchd/config.json      # 默认路径
```

```bash
node src/index.js manage pi-01a28d3b     # 写进配置文件
node src/index.js managed                # 读出来
```

配置文件不存在时，用 `DISPATCHD_MANAGED` 当初值：

```bash
DISPATCHD_MANAGED=pi-01a28d3b,pi-xxx node src/index.js serve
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
| `managed` | 看白名单 |
| `manage <name>` | 纳入管理 |
| `unmanage <name>` | 移出管理 |
| `review <name>` | 问题详情 + 可用命令 |
| `abort <name>` | **中止**：下发 abort，杀进程树 |
| `keep <name> "原因"` | 放过，记结论 |
| `notify <name> "原因"` | 通知人，不中止 |
| `tick` | 手动跑一次判定 |
| `serve` | 起守护进程 |

## 监工

监工是一个普通 pi 会话，用 CLI 当工具：

```bash
pi-dispatchd watch            # 1. 等新问题
pi-dispatchd review <name>    # 2. 拿材料（含会话文件）
pi-dispatchd abort <name>     # 3a. 中止
pi-dispatchd keep <name> "原因"   # 3b. 放过
```

提示词见 [docs/overseer-prompt.md](docs/overseer-prompt.md)，协议见 [docs/SUPERVISOR.md](docs/SUPERVISOR.md)。

## pi 扩展

```bash
cp -r plugins/pi/agent-dispatchd ~/.pi/agent/extensions/pi-dispatchd
```

它做三件事：**上报事件**、**执行 abort**、**goal 模式**。

goal 模式是内置的（源自 `pi-goal`，已 vendor 进 `vendor/pi-goal/` 并合并进本扩展），
不是第二个插件——`/goal` 只是这个扩展注册的一个命令。

```bash
/goal 把 operators.ts 的 seen 统一，跑通 npm test，提交
/goal status / pause / resume / clear
```

只有显式 `/goal` 才会自动续跑；没开 goal 的会话行为和以前完全一样。

认名：`DISPATCHD_NAME` 优先，没设就用会话 id 派生 `pi-<前8位>`。
`DISPATCHD_SUPERVISOR` 指定的监工会话免检。

## 配置

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `DISPATCHD_HUNG_MS` | `120000` | 工具卡住阈值 |
| `DISPATCHD_TICK_MS` | `5000` | 调度循环间隔 |
| `DISPATCHD_PORT` | `7788` | 监听端口 |
| `DISPATCHD_MANAGED` | 空 | 白名单初值（仅当配置文件里没有时使用） |
| `DISPATCHD_CONFIG` | `~/.pi-dispatchd/config.json` | 配置文件路径 |
| `DISPATCHD_POLL_MS` | `3000` | 扩展轮询命令间隔 |

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/report` | 扩展上报（只写台账） |
| GET | `/api/tasks` | 全量台账 |
| GET | `/api/tasks/:name` | 单任务 |
| POST | `/api/tasks/:name/abort` | 中止 |
| POST | `/api/tasks/:name/judge` | 记 keep / notify |
| GET | `/api/anomalies?wait=&peek=` | 问题长轮询（取走即清；`peek=1` 只看不取） |
| GET/POST | `/api/managed` | 白名单读写（写配置文件） |
| POST | `/api/tick` | 手动跑一次判定 |
| GET | `/api/commands?name=` | 扩展取命令 |
| GET | `/api/events` | SSE |
| GET | `/healthz` | 健康检查 |

## 测试

```bash
npm test              # 48 个用例
bash scripts/smoke.sh
```

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来，旧代码在
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/pi-dispatchd/tree/legacy/mybilibili-web) 分支。

## 历史

- `v0.3.0` 曾含 claude/codex/opencode/dsh 四家适配器
- `v1.2.x` 曾有过自动 abort / 自动催办 / 超时兜底，全部撤销
- `v2.0.0` 起：只记账，杀不杀由监工决定
- `v2.2.0` 起：问题清单标准化，只剩「工具卡住」一种
