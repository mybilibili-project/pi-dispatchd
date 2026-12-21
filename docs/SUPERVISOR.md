# 监工协议

调度台不判断、不处置。它只做一件事：**把可疑的会话记在台账里**。

判断和执行都由监工完成，工具是 CLI。

## 分工

| 谁 | 做什么 | 不做什么 |
|---|---|---|
| pi 扩展 | 上报事件；执行 `abort` | 不注入消息、不改请求、不自己判断 |
| 调度台 | 记账；提供 CLI 和 HTTP | 不自动 abort、不自动催、不做超时兜底 |
| 监工 | 看台账、读会话、决定杀不杀 | 不写代码、不改仓库 |

## 监工怎么干活

```bash
# 1. 看谁卡了
pi-dispatchd blocked

# 2. 拿材料（含 sessionFile、历史阻塞次数、上次判断）
pi-dispatchd review pi-01a28d3b

# 3. 读会话文件最近 20 条，判断
# 4. 下令
pi-dispatchd abort pi-01a28d3b                 # 中止
pi-dispatchd keep pi-01a28d3b "构建慢，正常"    # 放过
pi-dispatchd notify pi-01a28d3b "像在等人"      # 通知人，不中止
```

## 为什么不做自动 abort

因为「卡住」和「跑得久」在时间维度上无法区分。`npm test` 跑 3 分钟正常，`sleep 1; grep` 跑 3 分钟是挂死。

调度台没有上下文，它只有时间。让它自动杀，就是让它替监工猜。

## 累计怀疑

台账里每个会话有 `blocks` 数组（最近 20 条）。`review` 会显示：

```
历史阻塞: 3 次
  最近: bash@14:32, bash@15:10, edit@16:05
```

**跨次判断是监工的活，不是调度台的。** 调度台只负责把历史摆出来。

## 监工不回怎么办

什么都不发生。任务保持 `blocked`，你在 `status` 里看得见。

没有超时兜底——监工慢不等于该杀。

## 监工提示词

见 [overseer-prompt.md](overseer-prompt.md)。启动：

```bash
DISPATCHD_NAME=pi-overseer pi
```
