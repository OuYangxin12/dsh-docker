# dsh-docker-003：容器交互式终端（xterm + WebSocket + docker exec -it）

- **状态**：implemented
- **日期**：2026-08-15
- **涉及**：B4（容器终端）

## Problem

面板只有一次性命令（`dc_exec`）与日志，没有交互式终端；用户要求「访问容器的终端」。

## Decision

1. **传输**：浏览器 xterm（UMD）↔ WebSocket ↔ host 插件 ↔ PTY ↔ `docker exec -it <ctr> sh`。
   - 远程机：ssh2 `client.exec(cmd, { pty: {...} })`（PTY 走 SSH channel，`docker exec -it` 因此拿到 tty）；
   - 本机：node-pty `spawn('docker', ['exec','-it',...])`。
2. **xterm 来源**：不内嵌/不打包（手写 bundle 无构建、模块表无 xterm）——host 新增
   `/dsh-docker/vendor/xterm.{js,css}` 静态路由，从 profile node_modules 读文件吐出（候选：
   `DSH_PROFILE` profile → web profile），client 首次开终端时 `<script>`/`<link>` 加载一次。
   无 fit addon（xterm 5.3 不带）→ 手写 `fitTerminal`：读 `term._core._renderService.dimensions`
   算 cell 尺寸，失败用近似值。
3. **WS 协议**：server→client 原始文本（终端输出）；client→server JSON
   `{"type":"input","data"}` / `{"type":"resize","cols","rows"}`；容器退出/ws 关闭双向断开；
   错误（容器不存在/目标机不可达）先发错误文本再关闭。
4. **接线**：`webServer.registerUpgrade({path:'/dsh-docker/ws/terminal', handler})` +
   `WebSocketServer({noServer:true}).handleUpgrade`（镜像 better-sidebar 的 `/sidebar/ws/terminal`）。
   每 ws 一个 pty/exec 会话，`ctx.effect` 持有 wss 与 upgrade 的 disposer。
5. **UI**：容器行新增 `◉ 终端` 按钮（容器须运行中）；TerminalPane 内联于行内（标题 + 状态 +
   关闭；220px 高，ResizeObserver 自适应并同步 resize 给远端）。

## Alternatives

- 复用 better-sidebar 的终端 tab：那是宿主 shell 终端，非 `docker exec` 进容器，弃。
- 打包 xterm 进 client bundle：需构建工具链（环境无 esbuild/tsdown），且模块表不提供 xterm，弃。
- 纯文本假终端（textarea 逐行输入）：体验差，不满足「访问终端」，弃。

## Consequences

- 新增依赖：`ws`、`node-pty`（profile 已有/已 allowBuilds；插件目录按 realpath 解析需
  node_modules 符号链接——与 ssh2 同环境事实，见 001）。
- 危险面：终端 = 容器内完整 shell，与面板同信任域（本机 webServer + machines.json 凭据）。
- client.js 改动（刷新页面即生效）+ index.mjs 改动（需 web 重启，ESM 缓存）。
- 自测覆盖：真实 http server + node WebSocket → SSH → docker exec -it 全链路（含错误路径）。
