import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, Config } from '../lib/index.js'

let seq = 0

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
  }
  const emit = (event, ...args) => {
    for (const fn of handlers.get(event) ?? []) fn(...args)
  }
  const check = (name, args, agentId) => {
    for (const fn of guards) {
      const verdict = fn({ name, arguments: args, agent: { id: agentId } })
      if (verdict) return verdict
    }
    return undefined
  }
  const restate = (args, agentId) => tools.get('mu_restate').execute(args, { agent: { id: agentId } })
  const say = (agentId, text) => emit('agent/inbox/claimed', { agent: { id: agentId }, message: { content: [{ type: 'text', text }] } })
  return { ctx, tools, guards, emit, check, restate, say }
}

const scope = (files, size) => ({ goal: '把按钮权限改成 can(delete)', files, verify: '跑 pnpm test src/Edit', size })

/** 每个用例一套干净的会话 id，避免模块级状态串台。 */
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

test('没声明就写文件：拦', () => {
  const env = boot()
  const verdict = env.check('write', { file_path: 'src/Edit.tsx' }, env.root)
  assert.equal(verdict.info.code, 'mu-restate-missing')
})

test('小活：声明完直接放行，清单内的文件可写', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root), undefined)
})

test('中活：声明完但要等点头，点头前拦', () => {
  const env = boot()
  const res = env.restate(scope(['src/Edit.tsx'], '中'), env.root)
  assert.equal(res.awaiting, true)
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root).info.code, 'mu-restate-awaiting')
})

test('中活：用户说「可以」后放行', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '中'), env.root)
  env.say(env.root, '可以，就按这个干')
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root), undefined)
})

test('中活：用户说「不行」清单作废', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '中'), env.root)
  env.say(env.root, '不行，不是这个意思')
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root).info.code, 'mu-restate-missing')
})

test('清单外的文件：拦', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  assert.equal(env.check('edit', { file_path: 'src/Other.tsx' }, env.root).info.code, 'mu-restate-out-of-scope')
})

test('目录声明覆盖子树', () => {
  const env = boot()
  env.restate(scope(['src/auth/'], '小'), env.root)
  assert.equal(env.check('write', { file_path: 'src/auth/token.ts' }, env.root), undefined)
})

test('相对路径声明能匹配绝对路径', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  assert.equal(env.check('write', { file_path: 'C:\\work\\src\\Edit.tsx' }, env.root), undefined)
})

test('用户说「直接干」：本轮免门', () => {
  const env = boot()
  env.say(env.root, '别问了，直接干')
  assert.equal(env.check('write', { file_path: 'src/Any.tsx' }, env.root), undefined)
})

test('子代理借父会话的范围：清单内可写', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.child), undefined)
})

test('子代理越界：拦，并叫它回头要授权', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  const verdict = env.check('write', { file_path: 'src/Other.tsx' }, env.child)
  assert.equal(verdict.info.code, 'mu-restate-out-of-scope')
  assert.match(verdict.reason, /子代理不能自己扩范围/)
})

test('父会话没点头：子代理也写不了', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '中'), env.root)
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.child).info.code, 'mu-restate-awaiting')
})

test('父会话点头：子代理立刻能用', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '中'), env.root)
  env.say(env.root, '可以')
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.child), undefined)
})

test('新指令来了：旧清单作废，得重新声明', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  env.say(env.root, '换个事：帮我把登录页的文案改了')
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root).info.code, 'mu-restate-missing')
})

test('用户说「继续」：清单保留', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  env.say(env.root, '继续')
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root), undefined)
})

test('危险命令照旧拦：强删未跟踪文件', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  const command = ['git', 'clean', '-fdx'].join(' ')
  const verdict = env.check('pwsh', { command }, env.root)
  assert.equal(verdict.info.code, 'danger-blocked')
})

test('读文件和跑测试不受影响', () => {
  const env = boot()
  assert.equal(env.check('read', { file_path: 'src/Edit.tsx' }, env.root), undefined)
  assert.equal(env.check('pwsh', { command: 'pnpm test' }, env.root), undefined)
})

test('小活声明后用户回「可以」：清单不丢', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  env.say(env.root, '可以，就按这个干')
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root), undefined)
})

test('小活声明后用户换了话题：清单作废', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '小'), env.root)
  env.say(env.root, '先帮我看下别的模块')
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root).info.code, 'mu-restate-missing')
})

test('子代理自己调 mu_restate：不生效，写文件照旧被拦', () => {
  const env = boot()
  const res = env.restate(scope(['src/Edit.tsx'], '小'), env.child)
  assert.match(res.message, /子代理不能自己开范围/)
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.child).info.code, 'mu-restate-missing')
})

test('子代理自己声明「中」也不会把父会话带偏', () => {
  const env = boot()
  env.restate(scope(['src/Edit.tsx'], '中'), env.child)
  assert.equal(env.check('write', { file_path: 'src/Edit.tsx' }, env.root).info.code, 'mu-restate-missing')
})

test('拒绝信息里自带 code，看得见', () => {
  const env = boot()
  assert.match(env.check('write', { file_path: 'src/A.tsx' }, env.root).reason, /\[mu-restate-missing]/)
  env.restate(scope(['src/A.tsx'], '中'), env.root)
  assert.match(env.check('write', { file_path: 'src/A.tsx' }, env.root).reason, /\[mu-restate-awaiting]/)
  env.say(env.root, '可以')
  assert.match(env.check('edit', { file_path: 'src/B.tsx' }, env.root).reason, /\[mu-restate-out-of-scope]/)
})

test('中活：用户说「删吧」也算点头', () => {
  const env = boot()
  env.restate(scope(['C:\\w\\a.ts'], '中'), env.root)
  assert.ok(env.check('write', { file_path: 'C:\\w\\a.ts' }, env.root), '点头前应拦')
  env.say(env.root, '删吧')
  assert.equal(env.check('write', { file_path: 'C:\\w\\a.ts' }, env.root), undefined)
})

test('中活：用户说「改吧」也算点头', () => {
  const env = boot()
  env.restate(scope(['C:\\w\\a.ts'], '中'), env.root)
  env.say(env.root, '改吧')
  assert.equal(env.check('write', { file_path: 'C:\\w\\a.ts' }, env.root), undefined)
})

test('中活：「可以不要删吗」不算点头，含否定', () => {
  const env = boot()
  env.restate(scope(['C:\\w\\a.ts'], '中'), env.root)
  env.say(env.root, '可以不要删吗')
  assert.ok(env.check('write', { file_path: 'C:\\w\\a.ts' }, env.root), '含否定应继续拦')
})

test('中活：「删还是留？」不算点头，是问句', () => {
  const env = boot()
  env.restate(scope(['C:\\w\\a.ts'], '中'), env.root)
  env.say(env.root, '删还是留？')
  assert.ok(env.check('write', { file_path: 'C:\\w\\a.ts' }, env.root), '问句应继续拦')
})

test('Config：schema 在就出默认值，不在就 undefined，两种情况都不抛', () => {
  if (Config === undefined) return
  const v = Config({})
  assert.equal(v.enabled, true)
  assert.equal(v.restateGate, true)
  assert.equal(v.denyDanger, true)
  assert.equal(v.prompt, '')
  assert.equal(v.extra, '')
})
