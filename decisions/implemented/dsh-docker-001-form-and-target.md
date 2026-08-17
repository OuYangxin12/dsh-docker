# dsh-docker-001：形态选型与目标机解析

- **状态**：implemented
- **日期**：2026-08-15
- **涉及**：包形态（bundle vs 纯 cordis）、数据源（工作区机器 vs 本机）、client 构建策略

## Problem

用户要在 DSH Web 侧边栏查看「工作区机器」上的 docker 容器。需要决定：插件形态（是否带浏览器 UI、装进哪个通道）、「工作区机器」如何定义、client bundle 如何产出。

## Decision

1. **bundle 形态**（`dsh.bundle.patch` + `dsh.client`）：需要 Node half（跑 docker 查询）+ 浏览器 UI（侧边栏面板），带组合层声明，走 `dsh plugin --profile web add` 层栈安装（重启生效）。
2. **UI 宿主 = dsh-better-sidebar 的 tab 注册服务**（`ctx.betterSidebar.registerTab`）：环境已装 dsh-better-sidebar v0.11.0 且暴露该服务（README 文档化外部插件模式）；不自渲染整套侧边栏，避免与宿主 CSS/布局冲突。
3. **「工作区机器」解析链**（每请求）：显式 `machine` 参数 → 会话 cwd 沿目录树找 dsh-remote 镜像 `.dsh-remote-meta.json`（host/port/user）→ 匹配 `~/.dsh/remote-workspaces/machines.json` → dsh-remote 当前机（currentId）→ 本机 localhost。dsh-remote 未导出 SSH 服务，故自带 ssh2 连接池（凭据复用 machines.json）。
4. **client bundle 手写、无编译步骤**：逐字对齐 plugin-console tsdown 的 banner/footer 输出（CJS + `window.__ModuleLoader__.load({id, factory})`），react 由 client 模块表注入（factory require），全部样式 JS 内联（宿主 CSS 会覆盖注入 class）。零构建依赖，UI 变大再引入 esbuild。
5. **依赖仅声明 `ssh2`**（公共 npm 可解析，profile `pnpm-workspace.yaml` 已 allowBuilds）；`@deepseek-ai/*` 一律不声明（profile pnpm 闭包注入，声明反而解析失败）。

## Alternatives

- **纯 cordis 插件 + 自渲染侧边栏**：需自己处理定位/样式/宿主覆盖，重复造 better-sidebar 已提供的轮子，弃。
- **只查本机 docker**：不符合「工作区机器」（本会话工作区在远程 120.26.244.250），弃。
- **复用 dsh-remote 内部 SshPool**：未导出为服务，跨插件私有态耦合，弃。

## Consequences

- 需要 web 重启生效（bundle 层栈 boot 时读 + ESM 缓存）。
- 依赖 dsh-better-sidebar 在场（缺失时 client `console.warn` 优雅降级，不炸 boot）。
- 目标机凭据与 dsh-remote 同源同信任域；容器启停操作暴露在 127.0.0.1 webServer 上（README 安全节说明）。

## 环境事实（首次踩坑沉淀）

- **agent 的 bash 沙箱是 bwrap**：`bwrap --ro-bind / / --dev /dev --proc /proc --die-with-parent --tmpfs /tmp --bind <workspace> <workspace>`，是 `dsh web` 进程的子进程。
  推论 ① 沙箱内只能写会话工作区（profile 等目录写入报 EROFS——`dsh plugin add` 需提升沙箱权限到 danger-full-access 才能跑 pnpm）；
  推论 ② 在沙箱内 kill `dsh web` 会连带杀掉 bwrap 与当前 agent 回合；
  推论 ③ 沙箱内拉起的任何进程都继承只读根挂载命名空间——重拉起的 web 无法写 `~/.dsh`，会 EROFS 崩溃。**web 重启必须在沙箱外（用户本机 shell）执行**，已提供 `scripts/restart-web.sh`。
- **插件目录外无 node_modules**：pkg 链接进 profile 后，`lib/index.mjs` 的 `import 'ssh2'` 在 web 进程内经插件目录向上解析；开发自测时需在插件目录建 `node_modules/ssh2 → profile/node_modules/ssh2` 符号链接（ESM 不用 NODE_PATH）。
- **`docker ps`（无 `-a`）不列 exited 容器**：stop 后容器从默认列表消失属正确行为；UI 用「含已停止」开关传 `all=1`。

