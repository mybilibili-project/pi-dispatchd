# agent-dispatchd

> 全机 Agent 调度员 —— 这台机器上所有注册进系统的 agent，谁在干活、谁卡死、谁该派活。

设计与源码查证记录见 [DESIGN.md](DESIGN.md)。

```bash
node src/index.js serve          # 起调度台
node src/index.js status         # 看台账
```

## 旧代码

本仓库由旧 `mybilibili-web` 改造而来。旧代码完整封存于
[`legacy/mybilibili-web`](https://github.com/mybilibili-project/agent-dispatchd/tree/legacy/mybilibili-web) 分支：

- Vue 3 + Vite 仿 B 站前端，99 个文件
- 16 个 commit 历史完整保留
