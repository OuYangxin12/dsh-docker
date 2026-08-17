# dsh-docker-002：dc_* 模型工具 + dc_exec + 系统提示注入

- **状态**：implemented
- **日期**：2026-08-15
- **涉及**：agent 能力面（A1/A2/A3）

## Problem

面板只能「人」操作容器，agent 无法直接查/操作/在容器内执行命令。推荐排序里 A1+A2+A3 成本最低、让 agent 立即获得容器能力。

## Decision

1. **注册 9 个 `dc_*` 工具**（`ctx.tools.register(defineTool(...))`，inject 加 `tools`）：
   `dc_ps`（含 `all`）、`dc_start`/`dc_stop`/`dc_restart`（通用 actionTool 工厂）、
   `dc_rm`（独立实现，`force` → `docker rm -f`，危险操作在描述里显著标注）、
   `dc_logs`（`tail` 1..2000）、`dc_stats`（`--no-stream` 表）、`dc_inspect`（JSON 原样）、
   `dc_exec`（`docker exec <ctr> sh -c <cmd>`）。
2. **默认目标机**：工具无 sessionId，走 `resolveTarget(undefined, machine)` 解析链
   （无参数时落到 dsh-remote 当前机器 / 本机）；`machine` 参数可覆盖（`local` 或机器 id）。
   与面板的「会话 origin」解析不同是刻意取舍——工具跨会话，无法知道调用方会话 cwd。
3. **系统提示段**（inject 加 `systemPrompt`，`ctx.systemPrompt.section` order 87，
   紧邻 dsh-remote 的 88）：静态指引（工具清单 + 默认目标机 + dc_exec 用途），
   不注入实时快照——section text 是同步求值，避免阻塞 prompt 构建；agent 需要时自调 `dc_ps`。
4. **输出格式**：人读表格（`docker --format 'table ...'` 透传）而非 JSON——agent 与人都易读，
   且复用 runDocker 的双通道（remote shq 拼接 / local execFile 原样数组）。
5. **注册生命周期**：`ctx.effect` 持有 tools/section disposer；webServer 缺失时工具照常注册
   （CLI 组合也可用）。

## Alternatives

- 系统提示注入实时容器快照：需异步求值/缓存失效，复杂且每次 prompt 都打一次 SSH，弃（选静态指引 + 按需 `dc_ps`）。
- `dc_exec` 直接拼用户命令到 `docker exec <ctr> <cmd>`：绕过 sh -c 会让 `|`、`&&` 等 shell 语义失效（远端 exec 只经 sshd shell 拼接），用 `sh -c` 包裹保证容器内 shell 语义，弃前者。

## Consequences

- agent 现在能：查容器、启停重启删除、看日志/统计/inspect、在容器内跑隔离命令（配合 ubuntu-ws 的
  `/workspace` 挂载等于获得一个隔离执行环境）。
- 需要 web 重启生效（ESM 缓存——lib/index.mjs 已在进程内 import 过）。
- 新增危险面：`dc_rm`/`dc_exec` 由 agent 触发——描述与系统提示已标注危险；信任域与面板一致
  （本机 webServer + machines.json 凭据）。
