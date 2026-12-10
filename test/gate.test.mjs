import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../lib/index.js'

let seq = 0
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-mode-'))
let current = DIR

function makeCtx() {
  const handlers = new Map()
  const tools = new Map()
  const guards = []
  const ctx = {
    systemPrompt: { section() {} },
    tools: {
      register(def) { tools.set(def.name, def) },
      guard(fn) { guards.push(fn) },
    },
    on(event, fn) {
      const list = handlers.get(event) ?? []
      list.push(fn)
      handlers.set(event, list)
    },
    effect(fn) { fn() },
    get(name) {
      if (name === 'workingDirectory') return { get: () => current }
      return undefined
    },
  }
  const emit = (event, ...args) => {
    for (const fn of handlers.get(event) ?? []) fn(...args)
  }
  const agent = (id) => ({ id, session: {} })
  const check = (name, args, agentId) => {
    for (const fn of guards) {
      const verdict = fn({ name, arguments: args, agent: agent(agentId) })
      if (verdict) return verdict
    }
    return undefined
  }
  const call = (tool, args, agentId) => tools.get(tool).execute(args, { agent: agent(agentId), arguments: args })
  const say = (agentId, text) => emit('agent/inbox/claimed', { agent: agent(agentId), message: { content: [{ type: 'text', text }] } })
  const ran = (agentId, command, ok = true) => emit('tools/result', { name: 'pwsh', arguments: { command }, agent: agent(agentId) }, { isError: !ok, meta: { exitCode: ok ? 0 : 1 } })
  const setDir = (d) => { current = d }
  return { ctx, handlers, emit, check, call, say, ran, setDir }
}

function boot() {
  const env = makeCtx()
  apply(env.ctx, {})
  const id = ++seq
  const root = `root-${id}`
  const child = `child-${id}`
  env.emit('session/created', { id: child, header: { parentSession: root } })
  env.root = root
  env.child = child
  return env
}

const note = (files, text = '我理解成改这个文件') => ({ understand: text, files })
const analysis = (files, size) => ({
  problem: '按钮没权限也显示', cause: '判断写成了 user.role', plan: '换成 can(delete)',
  files, verify: 'pnpm test src/Edit', size,
})

test('没留痕就写文件：拦，码是 mu-trace-missing', () => {
  const env = boot()
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root).info.code, 'mu-trace-missing')
})

test('小活留一行 note 就放行，且落盘 .mu/notes.md', () => {
  const env = boot()
  const res = env.call('mu_note', note(['src/A.ts']), env.root)
  assert.ok(fs.existsSync(res.file), 'notes.md 应该落盘')
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
})

test('note 只能写声明过的文件，越界拦', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  assert.equal(env.check('write', { file_path: 'src/B.ts' }, env.root).info.code, 'mu-trace-out-of-scope')
})

test('中活分析单：直接开工，不等点头', () => {
  const env = boot()
  const res = env.call('mu_restate', analysis(['src/A.ts'], '中'), env.root)
  assert.equal(res.awaiting, false)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root).info.code, 'mu-task-missing')
  env.call('mu_task', { id: 't-mid', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
})

test('中活只有分析单、没任务单：拦，码 mu-task-missing', () => {
  const env = boot()
  env.call('mu_restate', analysis(['src/A.ts'], '中'), env.root)
  const verdict = env.check('write', { file_path: 'src/A.ts' }, env.root)
  assert.equal(verdict.info.code, 'mu-task-missing')
  assert.match(verdict.reason, /还没出任务单/)
})

test('任务单比分析单早：替不了新活，拦', () => {
  const env = boot()
  env.call('mu_task', { id: 't-old', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  env.call('mu_restate', analysis(['src/A.ts'], '中'), env.root)
  const verdict = env.check('write', { file_path: 'src/A.ts' }, env.root)
  assert.equal(verdict.info.code, 'mu-task-missing')
  assert.match(verdict.reason, /之前出的/)
})

test('小活只有 note：不需要任务单', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
})

test('大活分析单：停住等点头', () => {
  const env = boot()
  env.call('mu_restate', analysis(['src/A.ts'], '大'), env.root)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root).info.code, 'mu-trace-awaiting')
})

test('大活：用户说「可以」后放行（且必须出任务单）', () => {
  const env = boot()
  env.call('mu_restate', analysis(['src/A.ts'], '大'), env.root)
  env.say(env.root, '可以，就按这个干')
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root).info.code, 'mu-task-missing')
  env.call('mu_task', { id: 't-big', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
})

test('大活：用户说「改吧」也算点头', () => {
  const env = boot()
  env.call('mu_restate', analysis(['src/A.ts'], '大'), env.root)
  env.say(env.root, '改吧')
  env.call('mu_task', { id: 't-big2', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
})

test('用户说「不行」：留痕作废', () => {
  const env = boot()
  env.call('mu_restate', analysis(['src/A.ts'], '大'), env.root)
  env.say(env.root, '不行，不对')
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root).info.code, 'mu-trace-missing')
})

test('用户说新事情：留痕作废，要重新留', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  env.say(env.root, '换个事：把登录页文案改了')
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root).info.code, 'mu-trace-missing')
})

test('用户说「继续」：留痕保留', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  env.say(env.root, '继续')
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
})

test('用户说「直接干」：本轮免门', () => {
  const env = boot()
  env.say(env.root, '别问了，直接干')
  assert.equal(env.check('write', { file_path: 'src/Any.ts' }, env.root), undefined)
})

test('子代理不能自己留范围', () => {
  const env = boot()
  const res = env.call('mu_note', note(['src/A.ts']), env.child)
  assert.match(res.message, /子代理不能自己留范围/)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.child).info.code, 'mu-trace-missing')
})

test('子代理借父会话留痕的范围：清单内可写', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.child), undefined)
})

test('子代理越界：拦，并叫它回头要授权', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  const verdict = env.check('write', { file_path: 'src/B.ts' }, env.child)
  assert.equal(verdict.info.code, 'mu-trace-out-of-scope')
  assert.match(verdict.reason, /子代理不能自己扩范围/)
})

test('任务单：落盘 task.md，并成为文件范围', () => {
  const env = boot()
  const res = env.call('mu_task', {
    id: 't-demo', goal: '修按钮权限', steps: ['改判断', '补测试'],
    acceptance: ['按钮按权限显示'], forbidden: ['别动路由'], files: ['src/A.ts'],
  }, env.root)
  assert.ok(fs.existsSync(res.file))
  assert.match(fs.readFileSync(res.file, 'utf8'), /修按钮权限/)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
  assert.equal(env.check('write', { file_path: 'src/B.ts' }, env.root).info.code, 'mu-trace-out-of-scope')
})

test('验收报告：假证据被拒，标「没验」', () => {
  const env = boot()
  env.call('mu_task', { id: 't-fake', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  const res = env.call('mu_report', {
    task: 't-fake', changed: ['src/A.ts'], verified: ['pnpm test'], result: '完成',
  }, env.root)
  assert.equal(res.accepted, false)
  assert.deepEqual(res.unmatched, ['pnpm test'])
  assert.match(fs.readFileSync(res.file, 'utf8'), /没验/)
})

test('验收报告：真跑过的命令才认', () => {
  const env = boot()
  env.call('mu_task', { id: 't-ok', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  env.ran(env.root, 'pnpm test src/Edit')
  const res = env.call('mu_report', {
    task: 't-ok', changed: ['src/A.ts'], verified: ['pnpm test src/Edit'], result: '完成',
  }, env.root)
  assert.equal(res.accepted, true)
  assert.match(fs.readFileSync(res.file, 'utf8'), /真跑过/)
})

test('派活留痕：跑 subagent 会写 dispatch.md', () => {
  const env = boot()
  env.call('mu_task', { id: 't-disp', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  env.emit('tools/result', { name: 'subagent', arguments: { prompt: '修按钮权限' }, agent: { id: env.root, session: {} } }, { isError: false, meta: {} })
  const file = path.join(DIR, '.mu/tasks/t-disp/dispatch.md')
  assert.ok(fs.existsSync(file))
  assert.match(fs.readFileSync(file, 'utf8'), /subagent/)
})

test('危险命令照旧拦', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  assert.equal(env.check('pwsh', { command: ['git', 'clean', '-fdx'].join(' ') }, env.root).info.code, 'danger-blocked')
})

test('note 按天分文件，不塞一个大文件', () => {
  const env = boot()
  const res = env.call('mu_note', note(['src/A.ts']), env.root)
  assert.match(res.file.replace(/\\/g, '/'), /\.mu\/notes\/\d{4}-\d{2}-\d{2}\.md$/)
})

test('有任务单时 note 进任务目录', () => {
  const env = boot()
  env.call('mu_task', { id: 't-note', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  const res = env.call('mu_note', note(['src/A.ts']), env.root)
  assert.match(res.file.replace(/\\/g, '/'), /\.mu\/tasks\/t-note\/notes\.md$/)
})

test('读文件和跑测试不受影响', () => {
  const env = boot()
  assert.equal(env.check('read', { file_path: 'src/A.ts' }, env.root), undefined)
  assert.equal(env.check('pwsh', { command: 'pnpm test' }, env.root), undefined)
})

test('有 .git 的目录：自动把 .mu/ 写进 .gitignore', () => {
  const env = boot()
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-git-'))
  fs.mkdirSync(path.join(d, '.git'))
  env.setDir(d)
  env.call('mu_note', note(['src/A.ts']), env.root)
  assert.match(fs.readFileSync(path.join(d, '.gitignore'), 'utf8'), /^\.mu\/$/m)
})

test('没 .git 也没 .gitignore：不擅自建 .gitignore', () => {
  const env = boot()
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-plain-'))
  env.setDir(d)
  env.call('mu_note', note(['src/A.ts']), env.root)
  assert.equal(fs.existsSync(path.join(d, '.gitignore')), false)
})

test('WSL：声明 \\\\wsl.localhost 绝对路径，Linux 绝对路径写同一文件也放行', () => {
  const env = boot()
  const unc = ['', '', 'wsl.localhost', 'rocky9', 'data', 'x', 'src', 'A.ts'].join('\\')
  env.call('mu_note', note([unc]), env.root)
  assert.equal(env.check('write', { file_path: '/data/x/src/A.ts' }, env.root), undefined)
})

test('WSL：声明目录（带斜杠）覆盖 Linux 侧整棵目录', () => {
  const env = boot()
  const uncDir = ['', '', 'wsl.localhost', 'rocky9', 'data', 'x', 'src', ''].join('\\')
  env.call('mu_note', note([uncDir]), env.root)
  assert.equal(env.check('write', { file_path: '/data/x/src/deep/C.ts' }, env.root), undefined)
})

test('note 声明范围只加不减：先 A 后 B，回头写 A 仍放行', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  env.call('mu_note', note(['src/B.ts']), env.root)
  assert.equal(env.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
  assert.equal(env.check('write', { file_path: 'src/B.ts' }, env.root), undefined)
  assert.equal(env.check('write', { file_path: 'src/C.ts' }, env.root).info.code, 'mu-trace-out-of-scope')
})

test('越界报错直接给出该补的目录', () => {
  const env = boot()
  env.call('mu_note', note(['src/A.ts']), env.root)
  const verdict = env.check('write', { file_path: 'src/sub/B.ts' }, env.root)
  assert.equal(verdict.info.code, 'mu-trace-out-of-scope')
  assert.match(verdict.reason, /src\/sub\//)
  assert.match(verdict.reason, /结尾带斜杠=整个目录/)
})

test('目录声明覆盖子目录里的文件', () => {
  const env = boot()
  env.call('mu_note', note(['src/']), env.root)
  assert.equal(env.check('write', { file_path: 'src/deep/nested/C.ts' }, env.root), undefined)
})

test('任务单不给「不能碰」：拒绝，不落盘', () => {
  const env = boot()
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-nofob-'))
  env.setDir(d)
  const res = env.call('mu_task', { id: 't-nofob', goal: 'g', steps: ['s'], acceptance: ['a'], files: ['src/A.ts'] }, env.root)
  assert.equal(res.id, '')
  assert.match(res.message, /不能空/)
  assert.equal(fs.existsSync(path.join(d, '.mu/tasks/t-nofob/task.md')), false)
})

test('验收报告改动越界：标「越界改动」，不算完成', () => {
  const env = boot()
  env.call('mu_task', { id: 't-scope', goal: 'g', steps: ['s'], acceptance: ['a'], forbidden: ['别动路由'], files: ['src/A.ts'] }, env.root)
  env.ran(env.root, 'node --test')
  const res = env.call('mu_report', {
    task: 't-scope', changed: ['src/A.ts', 'src/Elsewhere.ts'], verified: ['node --test'], result: '完成',
  }, env.root)
  assert.equal(res.accepted, false)
  const md = fs.readFileSync(res.file, 'utf8')
  assert.match(md, /## 越界改动/)
  assert.match(md, /src\/Elsewhere\.ts/)
})

test('重载插件后状态从磁盘恢复：同一会话不用重新留痕', async () => {
  const env = boot()
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-persist-'))
  env.setDir(d)
  env.call('mu_note', note(['src/A.ts']), env.root)
  assert.ok(fs.existsSync(path.join(d, '.mu', '.state', `${env.root}.json`)), '状态该落盘')

  const fresh = await import(`../lib/index.js?reload=${Date.now()}`)
  const env2 = makeCtx()
  fresh.apply(env2.ctx, {})
  assert.equal(env2.check('write', { file_path: 'src/A.ts' }, env.root), undefined)
})
