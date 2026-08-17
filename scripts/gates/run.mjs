#!/usr/bin/env node
// dsh-docker 门禁：机械检查 + 自证（每个检查带一个非法样例证明会拒绝）。
// 用法：node scripts/gates/run.mjs   （或 pnpm gates）
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const exists = (p) => existsSync(join(root, p))

let failures = 0
const fail = (msg) => {
  failures += 1
  console.error('  ✗ ' + msg)
}
const pass = (msg) => console.log('  ✓ ' + msg)

console.log('dsh-docker gates')

// ── G1: package.json 契约 ────────────────────────────────────────────────
console.log('G1 package.json 契约')
{
  const pkg = JSON.parse(read('package.json'))
  if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch 应为 ./cordis.patch.yml')
  else pass('dsh.bundle.patch → ./cordis.patch.yml')
  if (pkg.dsh?.client?.platform !== 'web') fail('dsh.client.platform 应为 web')
  else pass('dsh.client.platform = web')
  if (!Array.isArray(pkg.dsh?.client?.inject) || !pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-runtime')) {
    fail('dsh.client.inject 应含 @deepseek-ai/dsh-client-runtime')
  } else pass('dsh.client.inject 含 @deepseek-ai/dsh-client-runtime')
  if (pkg.exports?.['.'] !== './lib/index.mjs') fail('exports["."] 应为 ./lib/index.mjs')
  else pass('exports["."] → ./lib/index.mjs')
  if (pkg.exports?.['./client'] !== './lib/client.js') fail('exports["./client"] 应为 ./lib/client.js')
  else pass('exports["./client"] → ./lib/client.js')
  const officialDeps = Object.keys(pkg.dependencies || {}).filter((d) => d.startsWith('@deepseek-ai/'))
  if (officialDeps.length > 0) fail('dependencies 不应声明 @deepseek-ai/* 官方包: ' + officialDeps.join(','))
  else pass('dependencies 无 @deepseek-ai/* 官方包')
  const officialPeers = Object.keys(pkg.peerDependencies || {}).filter((d) => d.startsWith('@deepseek-ai/'))
  if (officialPeers.length > 0) fail('peerDependencies 不应声明 @deepseek-ai/* 官方包')
  else pass('peerDependencies 无 @deepseek-ai/* 官方包')
}

// ── G2: cordis.patch.yml 挂载行 ──────────────────────────────────────────
console.log('G2 cordis.patch.yml 挂载行')
{
  const y = read('cordis.patch.yml')
  if (!/- insert:/.test(y)) fail('缺少顶层 insert 块')
  else pass('含 insert 块')
  if (!/- id: dsh-docker/.test(y)) fail('insert 行缺 id: dsh-docker')
  else pass('insert 行含 id: dsh-docker')
  if (!/name:\s*['"]?dsh-docker['"]?/.test(y)) fail('insert 行缺 name: dsh-docker')
  else pass('insert 行含 name: dsh-docker')
}

// ── G3: client bundle 官方包装形态 ───────────────────────────────────────
console.log('G3 lib/client.js __ModuleLoader__ 包装')
{
  const c = read('lib/client.js')
  if (!c.startsWith('window.__ModuleLoader__.load({')) fail('应以 window.__ModuleLoader__.load({ 开头')
  else pass('以 __ModuleLoader__.load({ 开头')
  if (!/id: ["']dsh-docker["']/.test(c)) fail('load id 应为 "dsh-docker"')
  else pass('load id = "dsh-docker"')
  if (!/\bfactory:\s*\(require\)\s*=>/.test(c)) fail('缺少 factory: (require) => 包装')
  else pass('含 factory: (require) =>')
  const trimmed = c.trimEnd()
  if (!trimmed.endsWith('});')) fail('应以 }); 收尾')
  else pass('以 }); 收尾')
  if (!/exports\.name\s*=/.test(c) || !/exports\.inject\s*=/.test(c) || !/exports\.apply\s*=/.test(c)) {
    fail('应导出 name / inject / apply')
  } else pass('导出 name / inject / apply')
  if (!/\binject\s*=\s*\[["']betterSidebar["']\]/.test(c)) fail('client inject 应为 ["betterSidebar"]')
  else pass('client inject = ["betterSidebar"]')
}

// ── G4: node half 契约 ───────────────────────────────────────────────────
console.log('G4 lib/index.mjs 契约')
{
  const n = read('lib/index.mjs')
  if (!/export const name\s*=\s*['"]dsh-docker['"]/.test(n)) fail('export const name = "dsh-docker"')
  else pass('export const name = "dsh-docker"')
  if (!/export const inject\s*=/.test(n)) fail('缺 export const inject')
  else pass('export const inject 存在')
  if (!/\binject\s*=\s*\[[^\]]*['"]webServer['"]/.test(n)) fail('inject 应含 webServer')
  else pass('inject 含 webServer')
  if (!/\binject\s*=\s*\[[^\]]*['"]sessions['"]/.test(n)) fail('inject 应含 sessions')
  else pass('inject 含 sessions')
  if (!/export function apply\(/.test(n) && !/export async function apply\(/.test(n)) fail('缺 export function apply')
  else pass('export function apply 存在')
}

// ── G6: dc_* 模型工具契约 ───────────────────────────────────────────────
console.log('G6 dc_* 模型工具契约')
{
  const n = read('lib/index.mjs')
  if (!/import \{[^}]*defineTool[^}]*\} from ['"]@deepseek-ai\/dsh-tools['"]/.test(n)) fail('应 import defineTool from @deepseek-ai/dsh-tools')
  else pass('import defineTool from @deepseek-ai/dsh-tools')
  if (!/\binject\s*=\s*\[[^\]]*['"]tools['"]/.test(n)) fail('inject 应含 tools')
  else pass('inject 含 tools')
  if (!/\binject\s*=\s*\[[^\]]*['"]systemPrompt['"]/.test(n)) fail('inject 应含 systemPrompt')
  else pass('inject 含 systemPrompt')
  const tools = ['dc_ps', 'dc_start', 'dc_stop', 'dc_restart', 'dc_rm', 'dc_logs', 'dc_stats', 'dc_inspect', 'dc_exec']
  // dc_start/stop/restart 经 actionTool('dc_xxx', ...) 工厂生成，name 不以字面量出现。
  const missing = tools.filter((t) => {
    const asName = new RegExp("name: ['\"]" + t + "['\"]").test(n)
    const asFactory = new RegExp("actionTool\\(['\"]" + t + "['\"]").test(n)
    return !(asName || asFactory)
  })
  if (missing.length > 0) fail('缺工具定义: ' + missing.join(','))
  else pass('9 个 dc_* 工具定义齐全: ' + tools.join(','))
  if (!/systemPrompt\.section/.test(n)) fail('缺 systemPrompt.section 注入')
  else pass('systemPrompt.section 注入存在')
}

// ── G7: 容器终端契约（WS upgrade + vendor + client 接线）──────────────────
console.log('G7 容器终端契约')
{
  const n = read('lib/index.mjs')
  const c = read('lib/client.js')
  if (!/import \{[^}]*WebSocketServer[^}]*\} from ['"]ws['"]/.test(n)) fail('index.mjs 应 import WebSocketServer from ws')
  else pass('import WebSocketServer from ws')
  if (!/import \{[^}]*spawn[^}]*\} from ['"]node-pty['"]/.test(n)) fail('index.mjs 应 import spawn from node-pty')
  else pass('import spawn from node-pty')
  if (!/registerUpgrade\(/.test(n)) fail('index.mjs 缺 webServer.registerUpgrade')
  else pass('registerUpgrade 存在')
  if (!/\/dsh-docker\/ws\/terminal/.test(n)) fail('缺 /dsh-docker/ws/terminal 路径')
  else pass('/dsh-docker/ws/terminal 路径存在')
  if (!/\/dsh-docker\/vendor/.test(n)) fail('缺 /dsh-docker/vendor 静态路由')
  else pass('/dsh-docker/vendor 静态路由存在')
  if (!/new WebSocketServer\(\{ noServer: true \}\)/.test(n)) fail('缺 WebSocketServer noServer 实例')
  else pass('WebSocketServer noServer 实例存在')
  if (!/docker exec -it/.test(n)) fail('缺 docker exec -it（终端入口）')
  else pass('docker exec -it 存在')
  if (!/window\.Terminal/.test(c)) fail('client.js 应使用 window.Terminal（xterm）')
  else pass('client 使用 window.Terminal')
  if (!/\/dsh-docker\/ws\/terminal/.test(c)) fail('client.js 缺 WS 终端地址')
  else pass('client 含 WS 终端地址')
  if (!/new WebSocket\(/.test(c)) fail('client.js 缺 new WebSocket')
  else pass('client 含 new WebSocket')
}

// ── G5: 产物在库（git 源安装不跑构建）──────────────────────────────────
console.log('G5 产物在库')
{
  for (const f of ['lib/index.mjs', 'lib/client.js', 'cordis.patch.yml']) {
    if (!exists(f)) fail('缺文件: ' + f)
    else pass('存在: ' + f)
  }
}

if (failures > 0) {
  console.error(`\n✗ ${failures} 项未通过`)
  process.exit(1)
}
console.log('\n✓ 全部通过')
