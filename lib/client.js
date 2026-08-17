window.__ModuleLoader__.load({
  id: "dsh-docker",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    let react = require("react");

    const { createElement: h, useEffect, useState, useCallback, useRef } = react;

    const name = "dsh-docker-client";
    const inject = ["betterSidebar"];

    const API = "/dsh-docker/api";

    // ── API helpers ─────────────────────────────────────────────────────────
    async function apiGet(path) {
      const res = await fetch(API + path, { method: "GET" });
      return res.json().catch(() => null);
    }
    async function apiPost(path) {
      const res = await fetch(API + path, { method: "POST" });
      return res.json().catch(() => null);
    }

    function params(machine, session, extra) {
      const p = [];
      if (machine && machine !== "auto") p.push("machine=" + encodeURIComponent(machine));
      if (session) p.push("session=" + encodeURIComponent(session));
      if (extra) {
        for (const k of Object.keys(extra)) {
          if (extra[k] !== undefined && extra[k] !== null && extra[k] !== "") p.push(k + "=" + encodeURIComponent(String(extra[k])));
        }
      }
      return p.length ? "?" + p.join("&") : "";
    }

    // ── styles（JS 内联，宿主无法覆盖）──────────────────────────────────────
    const S = {
      root: { display: "flex", flexDirection: "column", height: "100%", fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif", fontSize: 13, color: "var(--dsw-alias-label-primary)", boxSizing: "border-box" },
      header: { display: "flex", alignItems: "center", gap: 6, padding: "8px 10px", borderBottom: "1px solid var(--dsw-alias-border-l1)", flexWrap: "wrap" },
      select: { flex: 1, minWidth: 120, background: "var(--dsw-alias-bg-layer-2)", color: "var(--dsw-alias-label-primary)", border: "1px solid var(--dsw-alias-border-l2)", borderRadius: 4, padding: "3px 6px", fontSize: 12 },
      btn: { background: "var(--dsw-alias-bg-layer-2)", color: "var(--dsw-alias-label-primary)", border: "1px solid var(--dsw-alias-border-l2)", borderRadius: 4, padding: "3px 8px", fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" },
      btnDisabled: { opacity: 0.4, cursor: "not-allowed" },
      toggleRow: { display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--dsw-alias-label-secondary)", whiteSpace: "nowrap" },
      body: { flex: 1, overflowY: "auto", padding: 4 },
      summary: { padding: "6px 10px 2px", fontSize: 11, color: "var(--dsw-alias-label-secondary)" },
      row: { display: "flex", flexDirection: "column", gap: 2, padding: "6px 8px", borderBottom: "1px solid var(--dsw-alias-border-l1)" },
      rowTop: { display: "flex", alignItems: "center", gap: 6, minWidth: 0 },
      dot: { width: 8, height: 8, borderRadius: "50%", flexShrink: 0, marginTop: 2 },
      cname: { fontWeight: 600, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "ui-monospace, 'Cascadia Mono', Consolas, monospace" },
      meta: { color: "var(--dsw-alias-label-secondary)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", paddingLeft: 14 },
      actions: { display: "flex", gap: 4, paddingLeft: 14, paddingTop: 2 },
      aBtn: { background: "transparent", color: "var(--dsw-alias-brand-primary)", border: "1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent)", borderRadius: 3, padding: "1px 6px", fontSize: 11, cursor: "pointer" },
      aBtnDanger: { color: "var(--dsw-alias-state-error-primary)", borderColor: "color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent)" },
      aBtnWarn: { color: "var(--dsw-alias-state-warn-primary)", borderColor: "color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent)" },
      logs: { margin: "6px 0 2px 14px", padding: 6, background: "var(--dsw-alias-bg-layer-2)", border: "1px solid var(--dsw-alias-border-l1)", borderRadius: 4, maxHeight: 220, overflowY: "auto" },
      logsPre: { margin: 0, fontFamily: "ui-monospace, 'Cascadia Mono', Consolas, monospace", fontSize: 11, color: "var(--dsw-alias-label-primary)", whiteSpace: "pre-wrap", wordBreak: "break-all" },
      empty: { padding: "20px 10px", textAlign: "center", color: "var(--dsw-alias-label-secondary)", fontSize: 12 },
      error: { margin: 6, padding: 8, background: "color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)", border: "1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)", borderRadius: 4, color: "var(--dsw-alias-state-error-primary)", fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-all" },
      loading: { padding: "20px 10px", textAlign: "center", color: "var(--dsw-alias-label-secondary)", fontSize: 12 },
      footer: { padding: "4px 10px", fontSize: 10, color: "var(--dsw-alias-label-secondary)", borderTop: "1px solid var(--dsw-alias-border-l1)" },
      termBox: { margin: "6px 0 2px 14px", border: "1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 25%, transparent)", borderRadius: 4, overflow: "hidden", background: "var(--dsw-alias-bg-layer-2)" },
      termHead: { display: "flex", alignItems: "center", gap: 8, padding: "4px 8px", background: "color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, transparent)", borderBottom: "1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 15%, transparent)" },
      termHost: { height: 220, padding: 4 },
    };

    const STATE_COLORS = { running: "var(--dsw-alias-state-success-primary)", exited: "var(--dsw-alias-label-secondary)", paused: "var(--dsw-alias-state-warn-primary)", restarting: "var(--dsw-alias-state-warn-primary)", created: "var(--dsw-alias-label-secondary)", dead: "var(--dsw-alias-state-error-primary)" };
    const stateColor = (s) => STATE_COLORS[s] || "var(--dsw-alias-label-secondary)";

    const DOCKER_ICON = h(
      "svg",
      { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
      h("path", { d: "M3 9h18v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9z" }),
      h("path", { d: "M3 9l2-4h14l2 4" }),
      h("path", { d: "M12 9v4" }),
      h("path", { d: "M8 13h8" }),
    );

    // ── 容器终端（xterm）：vendor 由 host /dsh-docker/vendor/* 静态吐出 ──────
    let vendorPromise = null;
    function loadXtermVendor() {
      if (typeof window.Terminal !== "undefined") return Promise.resolve();
      if (vendorPromise) return vendorPromise;
      vendorPromise = new Promise((resolve, reject) => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "/dsh-docker/vendor/xterm.css";
        document.head.appendChild(link);
        const script = document.createElement("script");
        script.src = "/dsh-docker/vendor/xterm.js";
        script.onload = () => {
          if (typeof window.Terminal === "undefined") {
            vendorPromise = null;
            reject(new Error("xterm 已加载但 window.Terminal 缺失"));
            return;
          }
          resolve();
        };
        script.onerror = () => {
          vendorPromise = null;
          reject(new Error("加载 xterm 失败（/dsh-docker/vendor/xterm.js）"));
        };
        document.head.appendChild(script);
      });
      return vendorPromise;
    }

    /** 依容器元素尺寸调整 xterm（无 fit addon：读内部渲染尺寸，失败用近似值）。 */
    function fitTerminal(term, el) {
      const w = el.clientWidth || 300;
      const h = el.clientHeight || 160;
      let cw = 7.2;
      let ch = 16;
      try {
        const dims = term._core && term._core._renderService && term._core._renderService.dimensions;
        if (dims && dims.actualCellWidth > 1 && dims.actualCellHeight > 1) {
          cw = dims.actualCellWidth;
          ch = dims.actualCellHeight;
        }
      } catch {}
      const cols = Math.max(10, Math.floor(w / cw));
      const rows = Math.max(4, Math.floor(h / ch));
      term.resize(cols, rows);
      return { cols, rows };
    }

    /** 单个容器的交互式终端面板（xterm + WebSocket → docker exec -it）。 */
    function TerminalPane(props) {
      const { containerId, containerName, machine, sessionId, onClose } = props;
      const elRef = useRef(null);
      const [status, setStatus] = useState("connecting"); // connecting | connected | closed | error
      const [errText, setErrText] = useState("");

      useEffect(() => {
        let term = null;
        let ws = null;
        let ro = null;
        let themeObserver = null;
        let disposed = false;

        const send = (obj) => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify(obj));
            } catch {}
          }
        };

        const cleanup = () => {
          if (disposed) return;
          disposed = true;
          if (ro) { try { ro.disconnect(); } catch {} }
          if (themeObserver) { try { themeObserver.disconnect(); } catch {} }
          if (ws) { try { ws.close(); } catch {} }
          if (term) { try { term.dispose(); } catch {} }
        };

        (async () => {
          try {
            await loadXtermVendor();
            if (disposed) return;
            const el = elRef.current;
            if (!el) return;

            // xterm 用 canvas 渲染，var() 不解析——按当前主题选具体色值，
            // 并监听 body[data-ds-dark-theme]（宿主主题信号）实时切换。
            const XTERM_LIGHT = {
              background: "#ffffff",
              foreground: "#1f2937",
              cursor: "#4f46e5",
              selectionBackground: "rgba(79,70,229,0.25)",
            };
            const XTERM_DARK = {
              background: "#0b0f14",
              foreground: "#e5e7eb",
              cursor: "#93c5fd",
              selectionBackground: "rgba(147,197,253,0.3)",
            };
            const isDark = () => !!(document.body && document.body.hasAttribute("data-ds-dark-theme"));
            const applyTermTheme = () => {
              if (!term) return;
              try {
                term.options.theme = isDark() ? XTERM_DARK : XTERM_LIGHT;
              } catch {}
            };

            term = new window.Terminal({
              fontSize: 12,
              fontFamily: "ui-monospace, 'Cascadia Mono', Consolas, monospace",
              theme: isDark() ? XTERM_DARK : XTERM_LIGHT,
              scrollback: 2000,
              convertEol: true,
              cursorBlink: true,
            });
            term.open(el);
            const fit = () => fitTerminal(term, el);
            fit();

            // 主题实时跟随（用户切换 light/dark 时同步终端配色）。
            themeObserver = new MutationObserver(applyTermTheme);
            if (document.body) {
              themeObserver.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
            }

            const proto = location.protocol === "https:" ? "wss://" : "ws://";
            const qs =
              "container=" + encodeURIComponent(containerId) +
              (machine && machine !== "auto" ? "&machine=" + encodeURIComponent(machine) : "") +
              (sessionId ? "&session=" + encodeURIComponent(sessionId) : "") +
              "&cols=" + term.cols + "&rows=" + term.rows;
            ws = new WebSocket(proto + location.host + "/dsh-docker/ws/terminal?" + qs);

            ws.onopen = () => {
              if (!disposed) setStatus("connected");
            };
            ws.onmessage = (ev) => {
              if (!disposed && term) {
                try {
                  term.write(String(ev.data));
                } catch {}
              }
            };
            ws.onclose = () => {
              if (disposed) return;
              setStatus("closed");
              if (term) {
                try {
                  term.write("\r\n[dsh-docker] 连接已关闭\r\n");
                } catch {}
              }
            };
            ws.onerror = () => {
              if (disposed) return;
              setStatus("error");
              setErrText("WebSocket 连接失败（/dsh-docker/ws/terminal）");
            };

            term.onData((d) => send({ type: "input", data: d }));
            term.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));

            ro = new ResizeObserver(() => {
              if (disposed || !term) return;
              fit();
            });
            ro.observe(el);
          } catch (err) {
            if (!disposed) {
              setStatus("error");
              setErrText(String((err && err.message) || err));
            }
          }
        })();

        return cleanup;
      }, [containerId, machine, sessionId]);

      return h(
        "div",
        { style: S.termBox },
        h(
          "div",
          { style: S.termHead },
          h("span", { style: { fontWeight: 600, fontSize: 11, color: "var(--dsw-alias-state-success-primary)" } }, "◉ " + containerName + " 终端"),
          h(
            "span",
            { style: { fontSize: 10, color: status === "connected" ? "var(--dsw-alias-state-success-primary)" : status === "error" ? "var(--dsw-alias-state-error-primary)" : status === "connecting" ? "var(--dsw-alias-state-warn-primary)" : "var(--dsw-alias-label-secondary)" } },
            status === "connecting" ? "连接中…" : status === "connected" ? "已连接" : status === "error" ? "连接失败" : "已关闭",
          ),
          h("button", { style: Object.assign({}, S.aBtn, { marginLeft: "auto" }), onClick: onClose }, "✕ 关闭"),
        ),
        status === "error"
          ? h("div", { style: { padding: 8, color: "var(--dsw-alias-state-error-primary)", fontSize: 11, wordBreak: "break-all" } }, errText)
          : h("div", { ref: elRef, style: S.termHost }),
      );
    }

    // ── DockerTab 组件 ───────────────────────────────────────────────────────
    function DockerTab(props) {
      const scope = props.scope || {};
      const sessionId = scope.sessionId || "";
      const visible = props.visible !== false;

      const [machines, setMachines] = useState([]);
      const [current, setCurrent] = useState("auto");
      const [machineInfo, setMachineInfo] = useState(null);
      const [containers, setContainers] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState(null);
      const [showAll, setShowAll] = useState(false);
      const [autoRefresh, setAutoRefresh] = useState(true);
      const [logsFor, setLogsFor] = useState(null);
      const [logsText, setLogsText] = useState("");
      const [logsError, setLogsError] = useState(null);
      const [logsLoading, setLogsLoading] = useState(false);
      const [busy, setBusy] = useState(null); // container id being acted on
      const [termFor, setTermFor] = useState(null); // container id with open terminal

      const loadMachines = useCallback(async () => {
        const data = await apiGet("/machines");
        if (data && data.ok) {
          const list = [{ id: "auto", kind: "auto", label: "工作区机器（自动）" }].concat(data.machines || []);
          setMachines(list);
          if (data.currentId && current === "auto") {
            // keep auto as default — host resolves session origin first
          }
        }
      }, [current]);

      const loadContainers = useCallback(
        async (silent) => {
          if (!silent) setLoading(true);
          const data = await apiGet("/containers" + params(current, sessionId, showAll ? { all: "1" } : {}));
          if (!data) {
            setError("无法连接 /dsh-docker/api（插件未挂载？）");
            setContainers([]);
          } else if (!data.ok) {
            setError(data.error || "未知错误");
            setContainers([]);
          } else {
            setError(null);
            setContainers(data.containers || []);
            setMachineInfo(data.machine || null);
          }
          if (!silent) setLoading(false);
        },
        [current, sessionId, showAll],
      );

      // 初次加载：机器列表 + 容器。
      useEffect(() => {
        loadMachines();
        loadContainers();
      }, [loadMachines, loadContainers]);

      // 自动刷新（面板不可见时挂起；出错时暂停避免刷屏）。
      useEffect(() => {
        if (!autoRefresh || !visible || error) return;
        const timer = setInterval(() => {
          loadContainers(true);
        }, 5000);
        return () => clearInterval(timer);
      }, [autoRefresh, visible, error, loadContainers]);

      // 切换机器 / 全部开关 → 重载。
      useEffect(() => {
        loadContainers();
      }, [current, showAll]); // eslint-disable-line react-hooks/exhaustive-deps

      const doAction = async (container, action) => {
        setBusy(container.id);
        const data = await apiPost("/containers/" + encodeURIComponent(container.id) + "/" + action + params(current, sessionId, {}));
        if (data && data.ok) {
          await loadContainers(true);
        } else {
          setError((data && data.error) || "操作失败: " + action);
        }
        setBusy(null);
      };

      const toggleLogs = async (container) => {
        if (logsFor === container.id) {
          setLogsFor(null);
          return;
        }
        setLogsFor(container.id);
        setLogsLoading(true);
        setLogsError(null);
        const data = await apiGet("/containers/" + encodeURIComponent(container.id) + "/logs?tail=200" + params(current, sessionId, {}));
        if (data && data.ok) {
          setLogsText(data.logs || "");
          setLogsError(null);
        } else {
          setLogsText("");
          setLogsError((data && data.error) || "读取日志失败");
        }
        setLogsLoading(false);
      };

      const toggleTerm = (c) => {
        setTermFor(termFor === c.id ? null : c.id);
      };

      const rows = [];
      for (const c of containers) {
        const isRunning = c.state === "running";
        rows.push(
          h(
            "div",
            { key: c.id, style: S.row },
            h(
              "div",
              { style: S.rowTop },
              h("span", { style: Object.assign({}, S.dot, { background: stateColor(c.state) }) }),
              h("span", { style: S.cname, title: c.id }, c.name || c.id.slice(0, 12)),
              h("span", { style: { color: "var(--dsw-alias-label-secondary)", fontSize: 11 } }, c.state),
            ),
            h("div", { style: S.meta, title: c.status }, c.image + (c.ports ? "  ·  " + c.ports : "")),
            h(
              "div",
              { style: S.actions },
              h(
                "button",
                { style: Object.assign({}, S.aBtn, isRunning ? S.btnDisabled : {}), disabled: isRunning || busy === c.id, onClick: () => doAction(c, "start"), title: "启动" },
                "▶ start",
              ),
              h(
                "button",
                { style: Object.assign({}, S.aBtn, S.aBtnDanger, isRunning ? {} : S.btnDisabled), disabled: !isRunning || busy === c.id, onClick: () => doAction(c, "stop"), title: "停止" },
                "■ stop",
              ),
              h(
                "button",
                { style: Object.assign({}, S.aBtn, S.aBtnWarn, busy === c.id ? S.btnDisabled : {}), disabled: busy === c.id, onClick: () => doAction(c, "restart"), title: "重启" },
                "↻ restart",
              ),
              h(
                "button",
                { style: S.aBtn, onClick: () => toggleLogs(c), title: "日志" },
                logsFor === c.id ? "▾ 收起日志" : "≡ 日志",
              ),
              h(
                "button",
                {
                  style: Object.assign({}, S.aBtn, { color: "var(--dsw-alias-state-success-primary)", borderColor: "color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent)" }, isRunning ? {} : S.btnDisabled),
                  disabled: !isRunning || busy === c.id,
                  onClick: () => toggleTerm(c),
                  title: "交互式终端（docker exec -it，需容器运行中）",
                },
                termFor === c.id ? "◉ 收起终端" : "◉ 终端",
              ),
            ),
            logsFor === c.id
              ? h(
                  "div",
                  { style: S.logs },
                  logsLoading
                    ? h("div", { style: { color: "var(--dsw-alias-label-secondary)", fontSize: 11 } }, "加载中…")
                    : logsError
                      ? h("div", { style: { color: "var(--dsw-alias-state-error-primary)", fontSize: 11 } }, logsError)
                      : h("pre", { style: S.logsPre }, logsText || "(empty)"),
                )
              : null,
            termFor === c.id
              ? h(TerminalPane, {
                  containerId: c.id,
                  containerName: c.name,
                  machine: current,
                  sessionId,
                  onClose: () => setTermFor(null),
                })
              : null,
          ),
        );
      }

      return h(
        "div",
        { style: S.root },
        h(
          "div",
          { style: S.header },
          h(
            "select",
            { value: current, onChange: (e) => setCurrent(e.target.value), style: S.select },
            machines.map((m) => h("option", { key: m.id, value: m.id }, m.label)),
          ),
          h(
            "button",
            { style: S.btn, onClick: () => loadContainers(), title: "刷新" },
            "↻ 刷新",
          ),
          h(
            "label",
            { style: S.toggleRow },
            h("input", { type: "checkbox", checked: autoRefresh, onChange: (e) => setAutoRefresh(e.target.checked) }),
            "自动",
          ),
          h(
            "label",
            { style: S.toggleRow },
            h("input", { type: "checkbox", checked: showAll, onChange: (e) => setShowAll(e.target.checked) }),
            "含已停止",
          ),
        ),
        h(
          "div",
          { style: S.summary },
          (machineInfo ? machineInfo.label + " · " : "") + "容器 " + containers.length + " 个" + (containers.some((c) => c.state === "running") ? " · 运行中 " + containers.filter((c) => c.state === "running").length : ""),
        ),
        h(
          "div",
          { style: S.body },
          loading
            ? h("div", { style: S.loading }, "加载中…")
            : error
              ? h(
                  "div",
                  { style: S.error },
                  error,
                  h(
                    "div",
                    { style: { marginTop: 6 } },
                    h(
                      "button",
                      { style: Object.assign({}, S.btn, { background: "var(--dsw-alias-bg-layer-3)" }), onClick: () => loadContainers() },
                      "重试",
                    ),
                  ),
                )
              : rows.length === 0
                ? h("div", { style: S.empty }, showAll ? "该机器上没有容器" : "没有运行中的容器（勾选「含已停止」查看全部）")
                : rows,
        ),
        h("div", { style: S.footer }, "dsh-docker · " + (machineInfo ? machineInfo.label : "…")),
      );
    }

    // ── apply：注册 better-sidebar tab ───────────────────────────────────────
    function apply(ctx) {
      if (!ctx.betterSidebar) {
        console.warn("[dsh-docker] better-sidebar 服务不可用（dsh-better-sidebar 未安装？），跳过侧边栏 tab 注册");
        return;
      }
      ctx.effect(() =>
        ctx.betterSidebar.registerTab({
          id: "dsh-docker:containers",
          title: "Docker",
          icon: DOCKER_ICON,
          order: 80,
          single: true,
          component: DockerTab,
        }),
      );
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return exports;
  },
});
