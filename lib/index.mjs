// dsh-docker — DSH 侧边栏 Docker 容器面板 + 模型工具（Node half）。
//
// 两部分能力：
//   • 模型工具 dc_ps / dc_start / dc_stop / dc_restart / dc_rm / dc_logs /
//     dc_stats / dc_inspect / dc_exec（agent 直接操作工作区机器容器）；
//   • /dsh-docker/api/* JSON 路由，供浏览器端 better-sidebar「Docker」tab
//     调用（列表 / 启停 / 重启 / 日志）。
// 数据来源是「工作区机器」的 docker daemon：
//   • 目标机解析链（按请求）：显式 machine 参数 → 会话工作区 origin
//     （cwd 沿目录树向上找 dsh-remote 镜像的 .dsh-remote-meta.json，
//     再按 host/port/username 匹配 dsh-remote 机器注册表 machines.json）
//     → dsh-remote 当前机器（currentId）→ 本机 localhost。
//   • 远程机：ssh2 连接池 exec `docker ...`（password 或私钥，凭据复用
//     dsh-remote 的 machines.json）；本机：child_process execFile。
//   • 输出统一 JSON {ok, ...} / {ok:false, error}，所有异常被捕获为
//     JSON 错误，绝不把 SSH/docker 错误抛到 webServer 层。
//
// 路由挂在 DSH 本机 webServer（默认 127.0.0.1）上，与 dsh-remote 的
// /dsh-remote/* 同一信任域；容器启停/删除属用户本意操作（README 安全节说明）。

import { Client } from 'ssh2'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { WebSocketServer } from 'ws'
import { spawn as ptySpawn } from 'node-pty'

export const name = 'dsh-docker'

// 严格注入：webServer（路由）+ sessions（按 sessionId 读会话 cwd 解析
// 工作区机器）+ tools（dc_* 模型工具）+ systemPrompt（容器工具指引段）。
// 属性直取（同 plugin-console 模式）。
export const inject = ['webServer', 'sessions', 'tools', 'systemPrompt']

const DOCKER_TIMEOUT_MS = 20000
const MAX_OUTPUT_CHARS = 200000

// ── 路径 / 解析 helpers ────────────────────────────────────────────────────

/** DSH home（官方 dsh-paths 同款解析）。 */
function dshHome() {
  const env = process.env.DSH_HOME
  return env && env.trim() !== '' ? env : join(homedir(), '.dsh')
}

/** dsh-remote 的机器注册表（多机 SSH 列表 + 当前机）。 */
function machinesFilePath() {
  return join(dshHome(), 'remote-workspaces', 'machines.json')
}

function loadMachines() {
  try {
    const j = JSON.parse(readFileSync(machinesFilePath(), 'utf8'))
    if (Array.isArray(j.list)) {
      return { list: j.list, currentId: j.currentId || (j.list[0] && j.list[0].id) || null }
    }
  } catch {
    /* no registry yet */
  }
  return { list: [], currentId: null }
}

/** 单引号转义一个 shell 参数（远端命令拼接用）。 */
function shq(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}

function truncate(s, max) {
  const t = String(s)
  if (t.length <= max) return t
  return t.slice(0, max) + `\n…[truncated: ${t.length - max} more chars]`
}

/** 从会话 cwd 沿目录树向上（≤5 层）找 dsh-remote 镜像元数据文件。 */
function findMirrorMeta(cwd) {
  let dir = String(cwd || '')
  for (let i = 0; i < 5; i += 1) {
    if (!dir || dir === '/' || dir.length < 2) return null
    try {
      const meta = JSON.parse(readFileSync(join(dir, '.dsh-remote-meta.json'), 'utf8'))
      if (meta && meta.host) return meta
    } catch {
      /* keep walking up */
    }
    const idx = dir.lastIndexOf('/')
    if (idx <= 0) break
    dir = dir.slice(0, idx)
  }
  return null
}

/** 机器列表里按 host+port+username 找一条（无则 null）。 */
function findMachineByTarget(list, host, port, username) {
  const h = String(host || '')
  const u = String(username || '')
  for (const m of list) {
    if (m.host === h && (Number(m.port) || 22) === (Number(port) || 22) && (m.username || '') === u) return m
  }
  return null
}

// ── SSH 连接池（password / 私钥，keyed by machine id）──────────────────────

class SshPool {
  constructor() {
    /** machineId -> { client, connecting } */
    this.map = new Map()
  }

  _connect(machine) {
    const slot = this.map.get(machine.id)
    if (slot && slot.client) return Promise.resolve(slot.client)
    if (slot && slot.connecting) return slot.connecting

    const entry = { client: null, connecting: null }
    this.map.set(machine.id, entry)
    entry.connecting = new Promise((resolve, reject) => {
      const client = new Client()
      let settled = false
      const fail = (err) => {
        if (settled) return
        settled = true
        if (entry.client === client) entry.client = null
        entry.connecting = null
        reject(err)
      }
      client.on('ready', () => {
        if (settled) return
        settled = true
        entry.client = client
        entry.connecting = null
        resolve(client)
      })
      client.on('error', fail)
      client.on('close', () => {
        if (entry.client === client) entry.client = null
        fail(new Error('ssh connection closed'))
      })

      const opts = {
        host: machine.host,
        port: Number(machine.port) || 22,
        username: machine.username || 'root',
        readyTimeout: 15000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 3,
      }
      if (machine.password) {
        opts.password = machine.password
      } else {
        let keyPath = machine.privateKeyPath
        if (!keyPath) keyPath = join(homedir(), '.ssh', 'id_rsa')
        if (keyPath.startsWith('~/')) keyPath = join(homedir(), keyPath.slice(1))
        let key
        try {
          key = readFileSync(keyPath)
        } catch (err) {
          return fail(new Error(`cannot read private key "${keyPath}": ${err && err.message}`))
        }
        opts.privateKey = key
        opts.passphrase = machine.passphrase || undefined
      }
      client.connect(opts)
    }).catch((err) => {
      entry.connecting = null
      throw err
    })
    return entry.connecting
  }

  /** 在 machine 上跑一条远端命令；resolve { code, signal, stdout, stderr }。 */
  exec(machine, command) {
    return this._connect(machine).then(
      (client) =>
        new Promise((resolve, reject) => {
          client.exec(command, (err, stream) => {
            if (err) return reject(new Error('ssh exec failed: ' + ((err && err.message) || err)))
            let stdout = ''
            let stderr = ''
            let settled = false
            let exitCode = null
            let exitSignal = null
            const hardCap = MAX_OUTPUT_CHARS * 4
            const settle = () => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve({
                code: exitCode,
                signal: exitSignal,
                stdout: truncate(stdout, MAX_OUTPUT_CHARS),
                stderr: truncate(stderr, MAX_OUTPUT_CHARS),
              })
            }
            const timer = setTimeout(() => {
              if (settled) return
              exitCode = -1
              exitSignal = 'TIMEOUT'
              try {
                stream.close()
              } catch {}
              settle()
            }, DOCKER_TIMEOUT_MS)
            stream.on('close', (code, signal) => {
              if (settled) return
              exitCode = code
              exitSignal = signal
              settle()
            })
            stream.on('data', (d) => {
              if (stdout.length < hardCap) stdout += d
            })
            if (stream.stderr) {
              stream.stderr.on('data', (d) => {
                if (stderr.length < hardCap) stderr += d
              })
            }
            stream.on('error', (e) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              reject(new Error('ssh stream error: ' + ((e && e.message) || e)))
            })
          })
        }),
    )
  }

  close() {
    for (const [id, slot] of this.map) {
      if (slot && slot.client) {
        try {
          slot.client.end()
        } catch {}
      }
      this.map.delete(id)
    }
  }
}

// ── docker 查询 ─────────────────────────────────────────────────────────────

/** 本机 docker CLI（execFile，超时 + 输出上限）。 */
function dockerLocal(args) {
  return new Promise((resolve) => {
    execFile(
      'docker',
      args,
      { timeout: DOCKER_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_CHARS * 4, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const code = error && error.code
          if (code === 'ENOENT') {
            resolve({ code: -2, signal: null, stdout: '', stderr: 'docker: command not found (本机未安装 docker CLI)' })
            return
          }
          resolve({ code: typeof code === 'number' ? code : 1, signal: error.signal || null, stdout: String(stdout || ''), stderr: String(stderr || '') + (error.message ? '\n' + error.message : '') })
          return
        }
        resolve({ code: 0, signal: null, stdout: String(stdout || ''), stderr: String(stderr || '') })
      },
    )
  })
}

/** 目标机执行 `docker <args>`；返回 {ok, stdout, stderr, error?}。 */
async function runDocker(target, pool, args) {
  const cmd = 'docker ' + args.map(shq).join(' ')
  let res
  try {
    res = target.kind === 'local'
      ? await dockerLocal(args)
      : await pool.exec(target.machine, cmd)
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
  if (res.code === -2) return { ok: false, error: '目标机未安装 docker CLI（docker: command not found）' }
  if (res.signal === 'TIMEOUT') return { ok: false, error: `docker 命令超时（${DOCKER_TIMEOUT_MS}ms）` }
  if (res.code !== 0) {
    const err = (res.stderr || res.stdout || `exit ${res.code}`).replace(/\s+$/, '')
    return { ok: false, error: truncate(err, 4000) }
  }
  return { ok: true, stdout: res.stdout, stderr: res.stderr }
}

/** docker --format '{{json .}}' 的 JSONL → 容器记录数组。 */
function parseContainerLines(stdout) {
  const out = []
  for (const line of String(stdout).split('\n')) {
    const t = line.trim()
    if (!t) continue
    try {
      const j = JSON.parse(t)
      const names = String(j.Names || '')
      out.push({
        id: String(j.ID || ''),
        name: names.split(',').filter(Boolean)[0] || '',
        names: names.split(',').filter(Boolean),
        image: String(j.Image || ''),
        command: String(j.Command || ''),
        state: String(j.State || ''),
        status: String(j.Status || ''),
        ports: String(j.Ports || ''),
        createdAt: String(j.CreatedAt || ''),
        runningFor: String(j.RunningFor || ''),
        networks: String(j.Networks || ''),
        mounts: String(j.Mounts || ''),
        labels: String(j.Labels || ''),
      })
    } catch {
      /* skip malformed line */
    }
  }
  return out
}

// ── apply ──────────────────────────────────────────────────────────────────

export function apply(ctx) {
  const pool = new SshPool()
  ctx.effect(() => () => pool.close(), 'dsh-docker.close')

  /** 目标机解析：显式参数 > 会话工作区 origin > currentId > localhost。 */
  async function resolveTarget(sessionId, machineParam) {
    const { list, currentId } = loadMachines()

    // 1) 显式 machine 参数（client 下拉选择）。
    if (machineParam) {
      if (machineParam === 'local') return { kind: 'local', machine: null, id: 'local', label: '本机 localhost' }
      const m = list.find((x) => x.id === machineParam)
      if (m) return { kind: 'remote', machine: m, id: m.id, label: `${m.username || 'root'}@${m.host}` }
      return { kind: 'error', machine: null, id: machineParam, label: '', error: `机器不存在: ${machineParam}` }
    }

    // 2) 会话工作区 origin：cwd 沿目录树找 dsh-remote 镜像元数据。
    if (sessionId) {
      try {
        const sess = ctx.sessions && ctx.sessions.get(sessionId)
        const cwd = sess && sess.header && sess.header.cwd
        const meta = cwd ? findMirrorMeta(cwd) : null
        if (meta && meta.host) {
          const m = findMachineByTarget(list, meta.host, meta.port, meta.username)
          if (m) return { kind: 'remote', machine: m, id: m.id, label: `${m.username || 'root'}@${m.host}` }
          // 有镜像元数据但机器不在注册表：退化为按元数据直连（缺凭据时自然报错）。
          const fallback = {
            id: 'meta-' + String(meta.host).replace(/[^a-zA-Z0-9._-]/g, '_'),
            name: meta.host,
            host: meta.host,
            port: Number(meta.port) || 22,
            username: meta.username || 'root',
            password: '',
            privateKeyPath: '',
            passphrase: '',
            workspace: meta.remotePath || '',
          }
          return { kind: 'remote', machine: fallback, id: fallback.id, label: `${fallback.username}@${fallback.host}` }
        }
      } catch {
        /* sessions unavailable — fall through */
      }
    }

    // 3) dsh-remote 当前机器。
    if (currentId) {
      const m = list.find((x) => x.id === currentId)
      if (m) return { kind: 'remote', machine: m, id: m.id, label: `${m.username || 'root'}@${m.host}` }
    }

    // 4) 本机。
    return { kind: 'local', machine: null, id: 'local', label: '本机 localhost' }
  }

  /** 机器下拉列表：本机 + machines.json 全部远程机。 */
  function machineList() {
    const { list, currentId } = loadMachines()
    return {
      currentId,
      machines: [
        { id: 'local', kind: 'local', label: '本机 localhost' },
        ...list.map((m) => ({ id: m.id, kind: 'remote', label: `${m.username || 'root'}@${m.host}` })),
      ],
    }
  }

  /** 按 nameOrId 找到容器（先精确 id，再首个名字）。 */
  function findContainer(containers, nameOrId) {
    return containers.find((c) => c.id === nameOrId) || containers.find((c) => c.name === nameOrId)
  }

  // ── 模型工具（dc_*）：让 agent 直接操作工作区机器的容器 ────────────────
  // 默认目标 = resolveTarget(undefined, machine) 的解析链（无显式参数时
  // 落到 dsh-remote 当前机器 / 本机）；工具返回 { text }（render 为文本）。

  const toolOutput = {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { text: { type: 'string', required: true } },
    },
    render: (_a, v) => [{ type: 'text', text: v.text }],
  }

  /** 目标机错误 → 文本；否则返回 target。 */
  async function toolTarget(machine) {
    const target = await resolveTarget(undefined, machine)
    if (target.kind === 'error') return { error: target.error }
    return { target }
  }

  /** 表格式输出收尾（docker --format table 直接透传）。 */
  const fmtOut = (stdout) => String(stdout || '').replace(/\s+$/, '') || '(no output)'

  function actionTool(name, description, action) {
    return defineTool({
      name,
      description,
      parameters: {
        container: { type: 'string', required: true, description: '容器名或 ID' },
        machine: { type: 'string', description: '目标机器："local" 或 machines 列表里的机器 id（默认：当前工作区机器）' },
      },
      output: toolOutput,
      async execute(args) {
        const c = String(args.container || '').trim()
        if (!c) return { text: 'container is required' }
        const t = await toolTarget(args.machine)
        if (t.error) return { text: t.error }
        const r = await runDocker(t.target, pool, [action, c])
        if (!r.ok) return { text: `[${t.target.label}] ${r.error}` }
        return { text: `[${t.target.label}] ${action} ${c} ok\n` + fmtOut(r.stdout) }
      },
    })
  }

  const dockerTools = [
    defineTool({
      name: 'dc_ps',
      description:
        'List docker containers on the workspace machine (default) or a chosen machine. Default target resolves to the current dsh-remote machine (e.g. root@120.26.244.250); pass machine=local for the DSH host itself, or a machine id from the dsh-docker machines list. Output is a human table (name / image / state / status / ports).',
      parameters: {
        all: { type: 'boolean', description: 'Include stopped/exited containers (default false)' },
        machine: { type: 'string', description: 'Target machine: "local" or a machine id (default: current workspace machine)' },
      },
      output: toolOutput,
      async execute(args) {
        const t = await toolTarget(args.machine)
        if (t.error) return { text: t.error }
        const a = ['ps']
        if (args.all) a.push('-a')
        a.push('--format', 'table {{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}')
        const r = await runDocker(t.target, pool, a)
        if (!r.ok) return { text: `[${t.target.label}] ${r.error}` }
        return { text: `[${t.target.label}]\n` + fmtOut(r.stdout) }
      },
    }),

    actionTool('dc_start', 'Start a docker container on the workspace machine (or machine=...).', 'start'),
    actionTool('dc_stop', 'Stop a running docker container on the workspace machine (or machine=...).', 'stop'),
    actionTool('dc_restart', 'Restart a docker container on the workspace machine (or machine=...).', 'restart'),

    defineTool({
      name: 'dc_rm',
      description:
        'Remove a docker container (docker rm). DANGEROUS: destroys the container and its data. force=true force-removes a running container (docker rm -f).',
      parameters: {
        container: { type: 'string', required: true, description: '容器名或 ID' },
        force: { type: 'boolean', description: 'Force-remove a running container (docker rm -f)' },
        machine: { type: 'string', description: 'Target machine: "local" or a machine id (default: current workspace machine)' },
      },
      output: toolOutput,
      async execute(args) {
        const c = String(args.container || '').trim()
        if (!c) return { text: 'container is required' }
        const t = await toolTarget(args.machine)
        if (t.error) return { text: t.error }
        const a = args.force ? ['rm', '-f', c] : ['rm', c]
        const r = await runDocker(t.target, pool, a)
        if (!r.ok) return { text: `[${t.target.label}] ${r.error}` }
        return { text: `[${t.target.label}] rm ${c} ok\n` + fmtOut(r.stdout) }
      },
    }),

    defineTool({
      name: 'dc_logs',
      description: 'Show recent logs of a docker container on the workspace machine (or machine=...).',
      parameters: {
        container: { type: 'string', required: true, description: '容器名或 ID' },
        tail: { type: 'integer', description: '最近行数（默认 100，上限 2000）' },
        machine: { type: 'string', description: 'Target machine: "local" or a machine id (default: current workspace machine)' },
      },
      output: toolOutput,
      async execute(args) {
        const c = String(args.container || '').trim()
        if (!c) return { text: 'container is required' }
        const tail = Math.min(Math.max(Number(args.tail) || 100, 1), 2000)
        const t = await toolTarget(args.machine)
        if (t.error) return { text: t.error }
        const r = await runDocker(t.target, pool, ['logs', '--tail', String(tail), c])
        if (!r.ok) return { text: `[${t.target.label}] ${r.error}` }
        return { text: fmtOut(r.stdout) || '(empty log)' }
      },
    }),

    defineTool({
      name: 'dc_stats',
      description: 'One-shot resource usage of running containers (CPU / MEM / NET / PIDs) via docker stats --no-stream on the workspace machine (or machine=...).',
      parameters: {
        machine: { type: 'string', description: 'Target machine: "local" or a machine id (default: current workspace machine)' },
      },
      output: toolOutput,
      async execute(args) {
        const t = await toolTarget(args.machine)
        if (t.error) return { text: t.error }
        const r = await runDocker(t.target, pool, ['stats', '--no-stream', '--format', 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.NetIO}}\t{{.PIDs}}'])
        if (!r.ok) return { text: `[${t.target.label}] ${r.error}` }
        return { text: `[${t.target.label}]\n` + fmtOut(r.stdout) }
      },
    }),

    defineTool({
      name: 'dc_inspect',
      description: 'Inspect a docker container (docker inspect JSON) on the workspace machine (or machine=...). Useful for exit codes, restart policy, health status, mounts.',
      parameters: {
        container: { type: 'string', required: true, description: '容器名或 ID' },
        machine: { type: 'string', description: 'Target machine: "local" or a machine id (default: current workspace machine)' },
      },
      output: toolOutput,
      async execute(args) {
        const c = String(args.container || '').trim()
        if (!c) return { text: 'container is required' }
        const t = await toolTarget(args.machine)
        if (t.error) return { text: t.error }
        const r = await runDocker(t.target, pool, ['inspect', c])
        if (!r.ok) return { text: `[${t.target.label}] ${r.error}` }
        return { text: fmtOut(r.stdout) }
      },
    }),

    defineTool({
      name: 'dc_exec',
      description:
        'Run a shell command INSIDE a docker container via `docker exec <container> sh -c <command>` on the workspace machine (or machine=...). Use it for isolated builds / tests / scripts without touching the host. The container must be running.',
      parameters: {
        container: { type: 'string', required: true, description: '容器名或 ID（必须正在运行）' },
        command: { type: 'string', required: true, description: '容器内要执行的 shell 命令' },
        machine: { type: 'string', description: 'Target machine: "local" or a machine id (default: current workspace machine)' },
      },
      output: toolOutput,
      async execute(args) {
        const c = String(args.container || '').trim()
        const cmd = String(args.command || '').trim()
        if (!c) return { text: 'container is required' }
        if (!cmd) return { text: 'command is required' }
        const t = await toolTarget(args.machine)
        if (t.error) return { text: t.error }
        const r = await runDocker(t.target, pool, ['exec', c, 'sh', '-c', cmd])
        if (!r.ok) return { text: `[${t.target.label}] ${r.error}` }
        return { text: fmtOut(r.stdout) + (r.stderr && r.stderr.trim() ? '\n-- stderr --\n' + r.stderr.replace(/\s+$/, '') : '') }
      },
    }),
  ]

  // 注册工具（web / CLI 组合均可用；无 tools 服务时跳过）。
  const toolDisposers = []
  if (ctx.tools && typeof ctx.tools.register === 'function') {
    for (const t of dockerTools) {
      try {
        toolDisposers.push(ctx.tools.register(t))
      } catch (err) {
        console.warn(`[dsh-docker] tool ${t.name} register failed: ${(err && err.message) || err}`)
      }
    }
    console.log(`[dsh-docker] registered ${toolDisposers.length} docker tools: ${dockerTools.map((t) => t.name).join(', ')}`)
  }
  ctx.effect(() => () => { for (const d of toolDisposers) d && d() }, 'dsh-docker.tools')

  // ── 系统提示段：告知 agent 容器工具与默认目标机 ─────────────────────────
  if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    ctx.effect(() =>
      ctx.systemPrompt.section({
        name: 'dsh-docker',
        order: 87,
        text: () => {
          const { list, currentId } = loadMachines()
          const cur = list.find((m) => m.id === currentId)
          const def = cur ? `${cur.username || 'root'}@${cur.host}` : '本机 localhost'
          return (
            '## Docker containers\n' +
            `Docker tools dc_ps / dc_start / dc_stop / dc_restart / dc_rm / dc_logs / dc_stats / dc_inspect / dc_exec operate on the workspace machine (default: ${def}; pass machine=local for the DSH host). ` +
            'dc_exec runs a command inside a container via `docker exec <container> sh -c <command>` — use it for isolated builds/tests. ' +
            'The sidebar Docker tab (dsh-docker) mirrors these tools for manual use.'
          )
        },
      }),
      'dsh-docker.systemPrompt',
    )
  }

  const json = (res, status, body) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(body))
  }

  const readBody = (req) =>
    new Promise((resolve) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    })

  const webServer = ctx.webServer
  if (webServer === undefined) return

  const dispose = webServer.register({
    kind: 'prefix',
    path: '/dsh-docker/api',
    handler: async (req, res) => {
      const url = (req.url || '/').split('?')[0] || '/'
      const q = new URL(req.url || '/', 'http://localhost')
      const method = req.method || 'GET'
      const query = (k) => {
        const v = q.searchParams.get(k)
        return v === null ? undefined : v
      }

      try {
        // ── GET /machines — 机器下拉列表 ───────────────────────────────
        if (method === 'GET' && (url === '/dsh-docker/api/machines' || url === '/dsh-docker/api/machines/')) {
          json(res, 200, { ok: true, ...machineList() })
          return
        }

        // ── GET /containers — 容器列表 ─────────────────────────────────
        if (method === 'GET' && (url === '/dsh-docker/api/containers' || url === '/dsh-docker/api/containers/')) {
          const target = await resolveTarget(query('session'), query('machine'))
          if (target.kind === 'error') {
            json(res, 400, { ok: false, error: target.error })
            return
          }
          const args = ['ps']
          if (query('all') === '1') args.push('-a')
          args.push('--no-trunc', '--format', '{{json .}}')
          const r = await runDocker(target, pool, args)
          if (!r.ok) {
            json(res, 200, { ok: false, error: r.error, machine: { id: target.id, kind: target.kind, label: target.label } })
            return
          }
          const containers = parseContainerLines(r.stdout)
          const running = containers.filter((c) => c.state === 'running').length
          json(res, 200, {
            ok: true,
            machine: { id: target.id, kind: target.kind, label: target.label },
            containers,
            summary: { total: containers.length, running },
          })
          return
        }

        // ── POST /containers/<id>/<action> — start|stop|restart ────────
        const actionMatch = /^\/dsh-docker\/api\/containers\/([^/]+)\/(start|stop|restart)$/.exec(url)
        if (method === 'POST' && actionMatch !== null) {
          const nameOrId = decodeURIComponent(actionMatch[1])
          const action = actionMatch[2]
          const target = await resolveTarget(query('session'), query('machine'))
          if (target.kind === 'error') {
            json(res, 400, { ok: false, error: target.error })
            return
          }
          const r = await runDocker(target, pool, [action, nameOrId])
          if (!r.ok) {
            json(res, 200, { ok: false, error: r.error, machine: { id: target.id, kind: target.kind, label: target.label } })
            return
          }
          json(res, 200, { ok: true, action, id: nameOrId, output: truncate(r.stdout, 4000) })
          return
        }

        // ── GET /containers/<id>/logs?tail=N — 最近日志 ────────────────
        const logsMatch = /^\/dsh-docker\/api\/containers\/([^/]+)\/logs$/.exec(url)
        if (method === 'GET' && logsMatch !== null) {
          const nameOrId = decodeURIComponent(logsMatch[1])
          const tail = Math.min(Math.max(Number(query('tail')) || 200, 50), 5000)
          const target = await resolveTarget(query('session'), query('machine'))
          if (target.kind === 'error') {
            json(res, 400, { ok: false, error: target.error })
            return
          }
          const r = await runDocker(target, pool, ['logs', '--tail', String(tail), nameOrId])
          if (!r.ok) {
            json(res, 200, { ok: false, error: r.error, machine: { id: target.id, kind: target.kind, label: target.label } })
            return
          }
          json(res, 200, { ok: true, logs: r.stdout || '(empty)', tail })
          return
        }

        json(res, 404, { ok: false, error: 'not found: ' + url })
      } catch (err) {
        json(res, 500, { ok: false, error: String((err && err.message) || err) })
      }
    },
  })

  ctx.effect(() => dispose, 'dsh-docker.routes')

  // ── vendor 静态路由：从 profile node_modules 提供 xterm（UMD + CSS）───────
  // client bundle 不内嵌 xterm（模块表无、手写 bundle 不打包），由 host 读
  // 文件吐出；加载一次，浏览器缓存。解析候选：当前 profile → web profile →
  // 找不到返回 404 提示。
  let vendorRoot = null
  function resolveVendorRoot() {
    if (vendorRoot) return vendorRoot
    const prof = (process.env.DSH_PROFILE || '').trim()
    const candidates = []
    if (prof) candidates.push(join(dshHome(), 'profiles', prof, 'node_modules'))
    candidates.push(join(dshHome(), 'profiles', 'web', 'node_modules'))
    for (const c of candidates) {
      try {
        if (readFileSync(join(c, 'xterm', 'lib', 'xterm.js')).length > 0) {
          vendorRoot = c
          return c
        }
      } catch {
        /* try next */
      }
    }
    return null
  }

  const VENDOR_FILES = {
    'xterm.js': { rel: 'xterm/lib/xterm.js', type: 'text/javascript; charset=utf-8' },
    'xterm.css': { rel: 'xterm/css/xterm.css', type: 'text/css; charset=utf-8' },
  }

  const vendorDispose = webServer.register({
    kind: 'prefix',
    path: '/dsh-docker/vendor',
    handler: (req, res) => {
      const pathname = (req.url || '/').split('?')[0] || '/'
      const name = pathname.replace(/^\/dsh-docker\/vendor\//, '')
      const file = VENDOR_FILES[name]
      const root = resolveVendorRoot()
      if (!file || !root) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end('dsh-docker: xterm vendor file not found (需要 profile 安装 xterm)')
        return
      }
      try {
        const buf = readFileSync(join(root, file.rel))
        res.statusCode = 200
        res.setHeader('Content-Type', file.type)
        res.setHeader('Cache-Control', 'public, max-age=3600')
        res.end(buf)
      } catch (err) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end('dsh-docker: cannot read ' + file.rel + ': ' + ((err && err.message) || err))
      }
    },
  })
  ctx.effect(() => vendorDispose, 'dsh-docker.vendor')

  // ── 容器终端 WebSocket：docker exec -it（远程经 SSH PTY，本机经 node-pty）──
  // 协议：server→client 原始文本（终端输出）；client→server JSON：
  //   {"type":"input","data":"..."} / {"type":"resize","cols":N,"rows":N}
  // 连接关闭（容器退出 / ws 关闭 / 目标机错误）即双向断开。
  const termWss = new WebSocketServer({ noServer: true })
  ctx.effect(() => () => { try { termWss.close() } catch {} }, 'dsh-docker.terminal.wss')

  ctx.effect(() =>
    webServer.registerUpgrade({
      path: '/dsh-docker/ws/terminal',
      handler: (req, socket, head) => {
        termWss.handleUpgrade(req, socket, head, (ws) => {
          const q = new URL(req.url || '/', 'http://localhost')
          const container = (q.searchParams.get('container') || '').trim()
          const machine = (q.searchParams.get('machine') || '').trim() || undefined
          const session = (q.searchParams.get('session') || '').trim() || undefined
          const shell = (q.searchParams.get('shell') || 'sh').trim() || 'sh'
          const cols = Math.min(Math.max(Number(q.searchParams.get('cols')) || 80, 10), 500)
          const rows = Math.min(Math.max(Number(q.searchParams.get('rows')) || 24, 5), 200)

          const fail = (text) => {
            try { ws.send(text) } catch {}
            try { ws.close() } catch {}
          }

          void (async () => {
            if (!container) return fail('[dsh-docker] container is required')
            const target = await resolveTarget(session, machine)
            if (target.kind === 'error') return fail('[dsh-docker] ' + target.error)

            let closed = false
            const cleanup = () => {
              if (closed) return
              closed = true
              try { ws.close() } catch {}
            }

            if (target.kind === 'remote') {
              // 远程：ssh2 exec + pty（docker exec -it 需要 tty）。
              let stream = null
              try {
                const client = await pool._connect(target.machine)
                await new Promise((resolve, reject) => {
                  client.exec(
                    `docker exec -it ${shq(container)} ${shq(shell)}`,
                    { pty: { term: 'xterm-256color', rows, cols } },
                    (err, s) => {
                      if (err) return reject(err)
                      stream = s
                      resolve()
                    },
                  )
                })
              } catch (err) {
                return fail('[dsh-docker] 连接失败: ' + ((err && err.message) || err))
              }
              const onWsClose = () => {
                try { if (stream) stream.close() } catch {}
                cleanup()
              }
              ws.on('close', onWsClose)
              ws.on('error', onWsClose)
              ws.on('message', (data) => {
                if (closed || !stream) return
                let msg = null
                try { msg = JSON.parse(String(data)) } catch { return }
                if (msg.type === 'input' && typeof msg.data === 'string') {
                  try { stream.write(msg.data) } catch {}
                } else if (msg.type === 'resize') {
                  const c = Math.min(Math.max(Number(msg.cols) || cols, 10), 500)
                  const r = Math.min(Math.max(Number(msg.rows) || rows, 5), 200)
                  try { stream.setWindow(r, c, 0, 0) } catch {}
                }
              })
              stream.on('data', (d) => { if (!closed) { try { ws.send(d.toString('utf8')) } catch {} } })
              stream.stderr && stream.stderr.on('data', (d) => { if (!closed) { try { ws.send(d.toString('utf8')) } catch {} } })
              stream.on('close', (code, signal) => {
                if (!closed) { try { ws.send(`\r\n[dsh-docker] 会话结束 (exit ${code === null ? '?' : code}${signal ? ', ' + signal : ''})\r\n`) } catch {} }
                cleanup()
              })
              stream.on('error', () => cleanup())
            } else {
              // 本机：node-pty spawn docker exec -it。
              let pty = null
              try {
                pty = ptySpawn('docker', ['exec', '-it', container, shell], {
                  name: 'xterm-256color',
                  cols,
                  rows,
                  cwd: undefined,
                  env: process.env,
                })
              } catch (err) {
                return fail('[dsh-docker] 连接失败: ' + ((err && err.message) || err))
              }
              const onWsClose = () => {
                try { if (pty) pty.kill() } catch {}
                cleanup()
              }
              ws.on('close', onWsClose)
              ws.on('error', onWsClose)
              ws.on('message', (data) => {
                if (closed || !pty) return
                let msg = null
                try { msg = JSON.parse(String(data)) } catch { return }
                if (msg.type === 'input' && typeof msg.data === 'string') {
                  try { pty.write(msg.data) } catch {}
                } else if (msg.type === 'resize') {
                  const c = Math.min(Math.max(Number(msg.cols) || cols, 10), 500)
                  const r = Math.min(Math.max(Number(msg.rows) || rows, 5), 200)
                  try { pty.resize(c, r) } catch {}
                }
              })
              pty.onData((d) => { if (!closed) { try { ws.send(d) } catch {} } })
              pty.onExit(({ exitCode, signal }) => {
                if (!closed) { try { ws.send(`\r\n[dsh-docker] 会话结束 (exit ${exitCode}${signal ? ', ' + signal : ''})\r\n`) } catch {} }
                cleanup()
              })
            }
          })()
        })
      },
    }),
    'dsh-docker.terminal',
  )

  console.log('[dsh-docker] routes mounted at /dsh-docker/api + /dsh-docker/ws/terminal')
}
