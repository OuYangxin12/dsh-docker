<h1 align="center">dsh-docker</h1>

<p align="center">DSH 侧边栏 Docker 容器面板 —— 在 dsh-better-sidebar 里直接查看工作区机器上的 docker 容器，启停/重启/看日志，无需离开 harness。</p>

一个官方 bundle 插件：Node half 在 DSH webServer 上提供 `/dsh-docker/api/*`（经 SSH 查询远程工作区机器，或本机 docker CLI），client half 在 dsh-better-sidebar 注册「Docker」tab 渲染容器列表。

## 能力面

| UI | 作用 |
| --- | --- |
| 侧边栏「Docker」tab | 容器列表（状态色点 / 镜像 / 端口 / 状态）、机器下拉（工作区机器自动 / 本机 / 各远程机）、刷新与 5s 自动刷新、含已停止开关、start/stop/restart、`docker logs --tail 200` 日志面板 |

| 工具 | 作用 |
| --- | --- |
| `dc_ps` | 列出容器（`all` 含已停止；`machine` 切机器） |
| `dc_start` / `dc_stop` / `dc_restart` | 启停 / 重启容器 |
| `dc_rm` | 删除容器（危险；`force` 强删运行中） |
| `dc_logs` | 最近日志（`tail` 默认 100，上限 2000） |
| `dc_stats` | 一次性资源占用（CPU / MEM / NET / PIDs，`docker stats --no-stream`） |
| `dc_inspect` | `docker inspect` JSON（退出码 / 重启策略 / health / mounts） |
| `dc_exec` | 在容器内执行命令（`docker exec <ctr> sh -c <cmd>`）——隔离的构建/测试执行环境 |

| 数据源 | 说明 |
| --- | --- |
| 工作区机器（默认） | 按当前会话 cwd 沿目录树找 dsh-remote 镜像的 `.dsh-remote-meta.json` → 匹配 `machines.json` 机器；无则用 dsh-remote 当前机器 |
| 本机 localhost | 无任何远程机配置时的回退（DSH host 的 docker CLI） |
| 远程机器（显式） | 机器下拉/`machine` 参数选中任意 machines.json 里的机器，SSH（password/私钥）执行 docker 命令 |

模型工具默认作用于**当前工作区机器**（dsh-remote 当前机，`machine=local` 切本机）；每次会话系统提示会注入工具清单与默认目标机说明。

## 安装

bundle 插件，装进 web profile 后**重启 web 生效**：

```bash
# 本地目录（包根 = 含 package.json#dsh.bundle 的目录，产物已在 lib/）
dsh plugin --profile web add /path/to/dsh-docker
# 未来 git 源（产物入库，一行安装）：
# dsh plugin --profile web add "github:<owner>/dsh-docker#<ref>"
```

重启后：侧边栏（dsh-better-sidebar）的 **+** 菜单出现「Docker」tab（或设置里开启）。

前置依赖：`dsh-better-sidebar`（侧边栏宿主，暴露 `ctx.betterSidebar` 服务）；目标机器装好 docker CLI 且当前用户可访问 docker socket（root 或 docker 组）。

## 使用

1. 侧边栏 + 菜单 → **Docker**（或设置页 Side card 开启该 tab）。
2. 默认显示**工作区机器**的容器（本会话工作区若在远程机，则经 SSH 查询该机）；机器下拉可切到本机或其它已配置机器。
3. 行内操作：`▶ start` / `■ stop` / `↻ restart` / `≡ 日志`（最近 200 行）/ **`◉ 终端`**（运行中容器点开交互式 shell，xterm + WebSocket）；顶部可开「自动」5s 刷新、勾「含已停止」看全部容器。
4. 出错（SSH 不可达 / docker 未装 / 无机器）时面板显示可读错误 + 重试。

## HTTP API（host 侧）

| 路由 | 说明 |
| --- | --- |
| `GET /dsh-docker/api/machines` | 机器下拉列表（本机 + machines.json 全部） |
| `GET /dsh-docker/api/containers?machine=&all=1&session=` | 容器列表（JSONL 解析 `docker ps --format '{{json .}}'`） |
| `POST /dsh-docker/api/containers/<id>/<start\|stop\|restart>` | 容器操作 |
| `GET /dsh-docker/api/containers/<id>/logs?tail=200` | 最近日志 |
| `WS /dsh-docker/ws/terminal?container=&machine=&session=` | 容器交互式终端（`docker exec -it`；client→server JSON `{"type":"input"\|"resize"}`，server→client 原始终端输出） |
| `GET /dsh-docker/vendor/xterm.{js,css}` | xterm UMD/CSS（host 从 profile node_modules 静态吐出，client 首次开终端时加载） |

`machine` 省略时按「会话工作区 origin → dsh-remote 当前机器 → 本机」解析；`machine=local` 强制本机。

## 安全

- 路由挂在 DSH 本机 webServer（默认 `127.0.0.1`）上，与 dsh-remote 的 `/dsh-remote/*` 同一信任域。
- 远程机凭据复用 dsh-remote 的 `~/.dsh/remote-workspaces/machines.json`（password 明文存于本机文件，按敏感数据处理）。
- 面板可对容器执行启停/重启——只应把机器接入你可信的 DSH 环境。

## 插件管理

已装插件的管理，在 README 写一节推荐 plugin-registry 的薄控制台（浏览器面板）：管理 profile 插件安装态（bundle 层栈 + insert 行 + 启停），无需手改配置。安装：`dsh plugin --profile web add <plugin-registry>/packages/plugin/console`

## License

MIT
