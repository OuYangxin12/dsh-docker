#!/usr/bin/env node
// dsh-docker host half 端到端自测（不依赖 web 进程）：
// 用 mock ctx 加载 lib/index.mjs 的 apply()，捕获路由 handler，
// 模拟 HTTP 请求打到真实的 /dsh-docker/api/* 逻辑（真实 SSH + 真实 docker）。
// 用法：node scripts/selftest.mjs [machine|local|auto]
import { apply } from '../lib/index.mjs'

const routes = []
const upgrades = []
const disposers = []
const registeredTools = []
const ctx = {
  webServer: {
    register(route) {
      routes.push(route)
      return () => {}
    },
    registerUpgrade(route) {
      upgrades.push(route)
      return () => {}
    },
  },
  tools: {
    register(t) {
      registeredTools.push(t)
      return () => {}
    },
  },
  sessions: {
    get(id) {
      // 模拟本会话：cwd = 真实 dsh-remote 镜像目录（含 .dsh-remote-meta.json）
      if (id === 's-test') {
        return { header: { cwd: '/home/oyx/.dsh/remote-workspaces/120.26.244.250-root-22/proj-2a719436' } }
      }
      return undefined
    },
  },
  effect(fn) {
    // 真实 cordis：立即执行回调并持有返回的 disposer（HMR/禁用时清理）。
    disposers.push(fn)
    const r = fn()
    return typeof r === 'function' ? r : () => {}
  },
}

apply(ctx)
const route = routes.find((r) => r.kind === 'prefix' && r.path === '/dsh-docker/api')
if (!route) {
  console.error('✗ 未找到 /dsh-docker/api 路由（webServer 注入失败？）')
  process.exit(1)
}

async function request(method, url) {
  const req = {
    method,
    url,
    on() {},
  }
  let body = null
  const res = {
    statusCode: 0,
    setHeader() {},
    end(b) {
      body = b
    },
  }
  await route.handler(req, res)
  let parsed = null
  try {
    parsed = JSON.parse(body)
  } catch {
    parsed = { raw: body }
  }
  console.log(`\n── ${method} ${url} → ${res.statusCode}`)
  return parsed
}

let failures = 0
const check = (label, cond, detail) => {
  if (cond) console.log('  ✓ ' + label)
  else {
    failures += 1
    console.error('  ✗ ' + label + (detail ? ' — ' + detail : ''))
  }
}

const machineArg = process.argv[2] || 'auto'

// 1) 机器列表
const machines = await request('GET', '/dsh-docker/api/machines')
check('machines 返回 ok', machines.ok === true)
check('machines 含本机', (machines.machines || []).some((m) => m.id === 'local'))
const remoteMachines = (machines.machines || []).filter((m) => m.kind === 'remote')
check('machines 含远程机（machines.json）', remoteMachines.length > 0, JSON.stringify(remoteMachines))

// 2) 容器列表（auto → session origin → 120.26.244.250）
const sessionParam = machineArg === 'auto' ? '&session=s-test' : ''
const list = await request('GET', `/dsh-docker/api/containers?all=1${sessionParam}${machineArg !== 'auto' ? '&machine=' + machineArg : ''}`)
check('containers 返回 ok', list.ok === true, JSON.stringify(list).slice(0, 300))
check('解析出机器信息', !!(list.machine && list.machine.label))
console.log('  机器: ' + (list.machine && list.machine.label) + ' · 容器 ' + (list.containers || []).length + ' 个')
for (const c of (list.containers || []).slice(0, 8)) {
  console.log(`    ${c.state.padEnd(10)} ${c.name.padEnd(20)} ${c.image}`)
}
const ubuntu = (list.containers || []).find((c) => c.name === 'ubuntu-ws')
if (machineArg === 'local') {
  check('本机不含远程 ubuntu-ws', !ubuntu)
} else {
  check('找到 ubuntu-ws 容器', !!ubuntu, JSON.stringify((list.containers || []).map((c) => c.name)))
  if (ubuntu) {
    check('ubuntu-ws 字段完整', !!(ubuntu.id && ubuntu.image && ubuntu.status))
    const logs = await request('GET', `/dsh-docker/api/containers/${ubuntu.id}/logs?tail=50${sessionParam}${machineArg !== 'auto' ? '&machine=' + machineArg : ''}`)
    check('日志接口 ok', logs.ok === true, (logs.error || ''))
    if (logs.ok) console.log('  日志前 120 字: ' + String(logs.logs || '').slice(0, 120).replace(/\n/g, '⏎'))
  }
}

// 3) 目标机不可达的错误路径（fake machine id）
const bad = await request('GET', '/dsh-docker/api/containers?machine=does-not-exist')
check('未知机器 → 400 错误', bad.ok === false, JSON.stringify(bad))

// 4) 未定义路由 → 404
const nf = await request('GET', '/dsh-docker/api/nope')
check('未知路由 → 404', nf.ok === false)

// ── 5) 模型工具：注册清单 ────────────────────────────────────────────────
const TOOL_NAMES = ['dc_ps', 'dc_start', 'dc_stop', 'dc_restart', 'dc_rm', 'dc_logs', 'dc_stats', 'dc_inspect', 'dc_exec']
const toolByName = Object.fromEntries((registeredTools || []).map((t) => [t.name, t]))
console.log('\n── 模型工具注册（' + (registeredTools || []).length + ' 个）')
for (const n of TOOL_NAMES) {
  check('工具 ' + n + ' 已注册', !!toolByName[n])
}

// ── 6) 模型工具：真实执行（默认机器 → 远程 120.26.244.250）────────────────
console.log('\n── 模型工具执行（真实 SSH + 真实 docker）')
const toolRun = async (name, args) => {
  const t = toolByName[name]
  if (!t) return { text: '(missing tool ' + name + ')' }
  try {
    return await t.execute(args)
  } catch (err) {
    return { text: 'THREW: ' + String((err && err.message) || err) }
  }
}

const psOut = await toolRun('dc_ps', {})
check('dc_ps 默认机器 → 含 ubuntu-ws', /ubuntu-ws/.test(psOut.text || ''), (psOut.text || '').slice(0, 200))
console.log('  dc_ps:\n' + String(psOut.text || '').split('\n').slice(0, 4).map((l) => '    ' + l).join('\n'))

const psLocal = await toolRun('dc_ps', { machine: 'local' })
check('dc_ps machine=local → 含 birec', /birec/.test(psLocal.text || ''), (psLocal.text || '').slice(0, 200))

const execOut = await toolRun('dc_exec', { container: 'ubuntu-ws', command: 'echo hello-from-container && cat /etc/os-release | head -1 && ls /workspace | head -3' })
check('dc_exec 容器内执行成功', /hello-from-container/.test(execOut.text || ''), (execOut.text || '').slice(0, 300))
console.log('  dc_exec:\n' + String(execOut.text || '').split('\n').slice(0, 6).map((l) => '    ' + l).join('\n'))

const logsOut = await toolRun('dc_logs', { container: 'ubuntu-ws', tail: 30 })
check('dc_logs 返回 ok', !/error/i.test(logsOut.text || ''), (logsOut.text || '').slice(0, 200))

const statsOut = await toolRun('dc_stats', {})
check('dc_stats 含表头', /CPU|MEM/.test(statsOut.text || ''), (statsOut.text || '').slice(0, 200))

// ── 7) 容器终端 WebSocket（真实 http server + 真实 SSH + docker exec -it）────
console.log('\n── 容器终端 WebSocket 集成测试')
import('node:http').then(async ({ createServer }) => {
  const upgrade = upgrades.find((u) => u.path === '/dsh-docker/ws/terminal')
  check('注册了 /dsh-docker/ws/terminal upgrade', !!upgrade)
  const vendor = routes.find((r) => r.kind === 'prefix' && r.path === '/dsh-docker/vendor')
  check('注册了 /dsh-docker/vendor 静态路由', !!vendor)
  if (!upgrade) {
    console.log('\n' + (failures === 0 ? '✓ 自测全部通过' : `✗ ${failures} 项失败`))
    process.exit(failures === 0 ? 0 : 1)
  }

  // vendor 路由冒烟
  const vresObj = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v }, end(b) { this.body = String(b) } }
  await vendor.handler({ url: '/dsh-docker/vendor/xterm.js' }, vresObj)
  check('vendor xterm.js 可读', vresObj.statusCode === 200 && vresObj.body.length > 1000, vresObj.statusCode + ' len=' + vresObj.body.length)

  // 启动真实 http server，upgrade 事件接到插件注册的 handler
  const server = createServer((_req, res) => { res.statusCode = 404; res.end() })
  server.on('upgrade', (req, socket, head) => {
    try { upgrade.handler(req, socket, head) } catch (e) { socket.destroy() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  const terminalTest = (container, label) =>
    new Promise((resolve) => {
      const out = []
      let ws
      const timer = setTimeout(() => { try { ws && ws.close() } catch {} }, 30000)
      ws = new WebSocket(`ws://127.0.0.1:${port}/dsh-docker/ws/terminal?container=${encodeURIComponent(container)}&session=s-test&cols=80&rows=24`)
      ws.onmessage = (ev) => { out.push(String(ev.data)) }
      ws.onclose = () => {
        clearTimeout(timer)
        const text = out.join('')
        const ok = label.ok(text)
        check(label.name + (ok ? '' : ''), ok, text.slice(0, 400).replace(/\n/g, '⏎'))
        resolve()
      }
      ws.onerror = () => { clearTimeout(timer); check(label.name, false, 'ws error'); resolve() }
      ws.onopen = () => {
        setTimeout(() => {
          try { ws.send(JSON.stringify({ type: 'input', data: 'echo ws-test-ok-' + label.tag + '\n' })) } catch {}
          setTimeout(() => {
            try { ws.send(JSON.stringify({ type: 'input', data: 'exit\n' })) } catch {}
          }, 1500)
        }, 2000)
      }
    })

  // 正常路径：ubuntu-ws 上开 shell，跑 echo，退出。
  await terminalTest('ubuntu-ws', {
    name: '终端链路（ubuntu-ws）收到 shell 输出',
    tag: 'remote',
    ok: (text) => /ws-test-ok-remote/.test(text) || /\$|#/.test(text),
  })

  // 错误路径：不存在的容器 → 应收到错误文本并关闭。
  await terminalTest('definitely-not-running-xyz', {
    name: '终端错误路径（不存在容器）有反馈',
    tag: 'err',
    ok: (text) => /error|Error|no such|not found|失败/i.test(text),
  })

  server.close()

  // vendor 静态路由的 xterm.css 也冒烟一下
  const cssObj = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v }, end(b) { this.body = String(b) } }
  await vendor.handler({ url: '/dsh-docker/vendor/xterm.css' }, cssObj)
  check('vendor xterm.css 可读', cssObj.statusCode === 200 && cssObj.body.length > 100, cssObj.statusCode + ' len=' + cssObj.body.length)

  console.log('\n' + (failures === 0 ? '✓ 自测全部通过' : `✗ ${failures} 项失败`))
  process.exit(failures === 0 ? 0 : 1)
})
