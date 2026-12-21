# 监工协议

调度台自己不下"该不该杀"的结论。它只做三件事：

1. **确定性检测** —— 工具超时 / 整轮无事件（便宜、快、不会误判成"推理中"）
2. **递材料** —— 把可疑会话的线索发给一个专门的 pi 会话
3. **按结论执行** —— 监工说 abort 就 abort，说 keep 就放过

## 为什么不是一个脚本直接杀

因为"卡死"和"长命令"在时间维度上无法区分。一个 `npm test` 跑 3 分钟很正常，一个 `sleep 1; grep` 跑 3 分钟就是挂死。只有读了会话上下文才分得清。

## 监工是什么

一个普通的 pi 会话，装了 dispatchd 扩展，名字由 `DISPATCHD_NAME` 指定（如 `pi-overseer`），并在调度台启动时通过 `DISPATCHD_SUPERVISOR=pi-overseer` 登记。

它的输入是调度台通过命令通道发来的一条 `nudge`，内容形如：

```
【调度台 · 审查请求】
会话: pi-01a28d3b
sessionFile: /home/a1/.pi/agent/sessions/.../xxx.jsonl
cwd: /tmp
当前阻塞: hung 工具 bash 已运行 120s 无返回
已阻塞: 125s
历史阻塞: 2 次；近 60 分钟 2 次
上次判断: keep —— 构建慢，正常

请先读该会话文件最近若干条，判断它是「真的卡死」还是「长命令 / 正常推理 / 已明确说明」.
...
```

它的输出是一次 HTTP POST：

```bash
curl -s -X POST http://127.0.0.1:7788/api/review \
  -H 'content-type: application/json' \
  -d '{"name":"pi-01a28d3b","decision":"abort","reason":"bash 已 2 分钟无输出，且命令是 sleep+grep，明显挂死"}'
```

`decision` 三选一：

| 值 | 含义 | 调度台动作 |
|---|---|---|
| `abort` | 确实卡死 | 下发 `abort`，杀进程树 |
| `keep` | 正常长命令 | 放过；但记账，下次再卡就升级 |
| `notify` | 可疑但不想杀 | 放过，留给人看 |

## 累计怀疑（关键）

监工只判断**这一次**。调度台负责**跨次**：

```
第 1 次卡住 → 问监工 → keep（构建慢）
第 2 次卡住 → 不再问，直接 abort（ESCALATE_AFTER=2）
```

这就是"这次以为不是，下次又卡住就怀疑了"。历史存在台账的 `blocks` 数组里（保留最近 20 条）。

## 超时兜底

监工也会卡住，或者根本没起。所以：

- 问出去之后 `JUDGE_TIMEOUT_MS`（默认 60s）内没有 `/api/review`，调度台自己 abort
- 没配 `DISPATCHD_SUPERVISOR`，行为回退到"hung 直接 abort"

## 监工的提示词

见 [overseer-prompt.md](overseer-prompt.md)。启动方式：

```bash
DISPATCHD_NAME=pi-overseer pi
```

（扩展已在 `~/.pi/agent/extensions/pi-dispatchd.js`，会自动加载。）

## 判断标准（给监工）

倾向 `keep`：

- 工具是 `bash`，命令里有 `npm test` / `make` / `cargo build` / `docker build` 这类长任务
- 会话最后几条显示 agent 明确说过"我要跑 X，大概要几分钟"
- 阻塞时间 < 5 分钟

倾向 `abort`：

- 命令本该秒回（`grep` / `ls` / `cat` / `git status`）却超过 2 分钟
- 命令里有 `sleep` 且在等异步状态
- 同一会话已经因此卡过
- 会话最后一条是工具调用，之后没有任何消息（真挂）

倾向 `notify`：

- 看起来像人在等 agent 回话（`ui_prompt`），不是工具挂
- 证据不足，但已经卡了很久
