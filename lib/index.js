/**
 * dsh-mu-mode — mu 模式：万事留痕
 *
 * 1) 常驻提示段：mu 流程压在每个会话上，不用喊技能。
 * 2) 留痕：动文件前先留「我理解成什么」——mu_note 一行，或 mu_restate 分析单。
 * 3) 落盘：任务单 / 派发 / 验收报告写 <cwd>/.mu/tasks/<任务号>/，理解条流水写 .mu/notes.md。
 * 4) 对账：验收报告里的验证命令必须在本会话真跑过且退出码 0，否则登记失败，标「没验」。
 *
 * 门只有两条：没留痕不许动文件；危险动作（删、强推、格式化、发布、花钱、出网）先问。
 * 大活才停下等点头，中小活留痕即开工。
 */

import fs from 'node:fs'

const MU_SECTION = `# mu 模式（万事留痕）

常驻规则，不是可选技能。每步都留痕，做完要能对账。

## 流水线
mu-goal（对目标）→ mu-plan（写方案）→ mu-code（边测边写）→ mu-review（挑毛病）→ mu-ship（交付）
不在链上、随时用：mu-handoff（交接）、mu-context-audit（瘦身）
全程常开：mu-danger-guard（先问一句）
维护档：mu-skill-maintain（养技能）

## 留痕（插件硬拦）
动文件前，先留一条自己的理解，再动手：
- 小活（改一行、改文案、改错字）：调 mu_note，一行写「我理解成 X，改这里」。不阻塞。
- 中活、大活：调 mu_restate，写清 问题 / 根因（查不到写「待查」）/ 方案 / 文件 / 验法 / 档位。
- 中活大活先出任务单（mu_task）：目标、步骤、每步验收标准、不能碰什么。没出任务单，写文件会被拦。
- 派活时把范围写进任务单；子代理只能用这个范围，越界硬拦。
- 每个任务干完必须交验收报告（mu_report）：改了啥、验了啥、真实结果、完成或没完成。改动超出任务单范围会被标「越界改动」，不算完成。

## 不能假装做完
验收报告里写的验证命令，必须在本次会话真跑过、退出码 0。
对不上就登记失败，报告标「没验」。没跑过就写「没验」，不许写「应该可以」。

## 留痕落在哪
项目根 .mu/ 下：.mu/notes/<日期>.md（没任务时按天分）、.mu/tasks/<任务号>/{notes,task,dispatch,report}.md
.mu/ 自动进项目 .gitignore（有 .git 或已有 .gitignore 时），不用手动加。

## 门
- 没留痕就 write/edit：拦。
- 只许改声明过的文件：越界拦。
- 大活、删数据、改公共接口、发布、迁移：停下等用户点头。
- 删东西、往外推、花钱、出网：永远先问。

## 说话
从第一性原理想问题，别拿「惯例如此」当理由。
能跑的最小实现优先，别为臆想的边界加检查。
短句、直给、大白话：不堆形容词，不来客套，不用生僻词和洋词行话。`

/** 不可逆动作：命中就拦，除非用户这轮明确点头。 */
const DANGER_RULES = [
  { rule: /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b/i, what: 'rm -rf 递归强删' },
  { rule: /\bRemove-Item\b[^\n]*(?:-Recurse|\/s\b)/i, what: 'Remove-Item 递归删除' },
  { rule: /\brmdir\s+\/s\b/i, what: 'rmdir /s 删整棵目录' },
  { rule: /\bdel\s+\/[a-z]*[fsq]/i, what: 'del 强删' },
  { rule: /\bgit\s+reset\s+--hard\b/i, what: 'git reset --hard' },
  { rule: /\bgit\s+clean\s+-[a-z]*f[a-z]*/i, what: 'git clean -f 删未跟踪文件' },
  { rule: /\b(?:format|mkfs(?:\.\w+)?)\s+[A-Za-z]:/i, what: '格式化磁盘' },
  { rule: /\b(?:Stop-Computer|Restart-Computer|shutdown\s+\/[sr])\b/i, what: '关机或重启' },
  { rule: /\bdrop\s+(?:database|schema)\b/i, what: 'DROP DATABASE' },
]

/** 否决词：一份名单，两处共用。 */
const NO = /(不对|不行|不是这个|别这样|别|不要|不用|先别|算了|暂停|停下|停|等等|错了|再想想)/

/** 明确点头。 */
const CONSENT = /(可以|没问题|开干|就按这个|就这么干|继续|好的?|行|批准|同意|^对$|^ok$)/i

/** 短指令式点头：整句就是「删吧」「改吧」「上」。 */
const SHORT_GO = /^(删|改|上|干|跑|做|修|动|开始|开工|动手|来吧)(掉|吧|了|啊|呢|起来|一下|它|这个)?$/

/** 用户明说别问：本轮免门。 */
const EXEMPT = /(直接干|不用问|跳过复述|别问了|直接做|免检)/

/** 接着上一轮干活，别清理解条。 */
const CONTINUE = /^\s*(继续|接着|往下|go|继续吧|就这样)\s*[。.!！]?\s*$/i

const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'patch', 'apply_patch', 'create_file', 'str_replace_editor'])
const SHELL_TOOLS = new Set(['pwsh', 'bash', 'shell', 'terminal'])
const DISPATCH_TOOLS = new Set(['subagent', 'subagent_fork', 'workflow'])

const parentOf = new Map()
const gateState = new Map()
const stateCwd = new Map()
const lastUserText = new Map()
const evidence = new Map()

/** 分析单与任务单的先后，用自增序号判，不用时间戳：同一毫秒会并列。 */
let order = 0
const nextOrder = () => ++order

function textOf(message) {
  const content = message && message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((b) => b && b.type === 'text').map((b) => b.text ?? '').join('\n')
}

function commandOf(args) {
  if (!args || typeof args !== 'object') return ''
  const raw = args.command ?? args.cmd ?? args.script ?? args.prompt
  return typeof raw === 'string' ? raw : ''
}

function pathOf(args) {
  if (!args || typeof args !== 'object') return ''
  const raw = args.file_path ?? args.path ?? args.filePath ?? args.file ?? args.target
  return typeof raw === 'string' ? raw : ''
}

function normPath(value) {
  return String(value).trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/')
    .replace(/^\/\/wsl(?:\$|\.localhost)\/[^/]+/i, '') // \\wsl.localhost\rocky9\data\x 与 /data/x 认成一条
    .replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase()
}

function covers(declared, target) {
  const d = normPath(declared)
  const t = normPath(target)
  if (!d || !t) return false
  if (/[\\/]$/.test(String(declared).trim())) return t === d || t.startsWith(`${d}/`) || t.includes(`/${d}/`)
  return t === d || t.endsWith(`/${d}`)
}

function rootOf(agentId) {
  let id = agentId
  const seen = new Set()
  while (typeof id === 'string' && parentOf.has(id) && !seen.has(id)) {
    seen.add(id)
    id = parentOf.get(id)
  }
  return id
}

function isGo(said) {
  if (!said || NO.test(said)) return false
  if (CONSENT.test(said)) return true
  const s = said.trim()
  return s.length <= 6 && SHORT_GO.test(s)
}

function ensureState(ctx, agentId, agent) {
  const root = rootOf(agentId)
  if (typeof root !== 'string') return undefined
  if (!gateState.has(root)) {
    const cwd = cwdOfAgent(ctx, agent)
    stateCwd.set(root, cwd)
    // 内存里没有就从磁盘读回：重载插件不该让进行中的活回到零。
    gateState.set(root, loadState(cwd, root) ?? { note: null, analysis: null, task: null })
  }
  return gateState.get(root)
}

/** 状态变了就落盘，下次重载能捡回来。 */
function commit(agentId, st) {
  const root = rootOf(agentId)
  const cwd = root && stateCwd.get(root)
  if (cwd && st) saveState(cwd, root, st)
}

function scopeOf(st) {
  const out = []
  for (const list of [st?.task?.files, st?.analysis?.files, st?.note?.files]) {
    if (Array.isArray(list)) out.push(...list)
  }
  return out
}

function cwdOfAgent(ctx, agent) {
  try {
    const session = agent?.session
    const wd = ctx.get?.('workingDirectory')
    if (session && wd && typeof wd.get === 'function') return wd.get(session)
  } catch {
    /* 取不到就退回进程目录 */
  }
  return process.cwd()
}

const cwdOf = (ctx, exec) => cwdOfAgent(ctx, exec?.agent)

const muRoot = (cwd) => `${String(cwd).replace(/[\\/]+$/, '')}/.mu`
const statePath = (cwd, agentId) => `${muRoot(cwd)}/.state/${String(agentId).replace(/[^\w.-]/g, '_')}.json`

function loadState(cwd, agentId) {
  try {
    return JSON.parse(fs.readFileSync(statePath(cwd, agentId), 'utf8'))
  } catch {
    return undefined
  }
}

function saveState(cwd, agentId, st) {
  try {
    fs.mkdirSync(`${muRoot(cwd)}/.state`, { recursive: true })
    fs.writeFileSync(statePath(cwd, agentId), JSON.stringify(st), 'utf8')
  } catch {
    /* 写不进就只留内存，别拦活 */
  }
}

/** 留痕目录进 .gitignore：有 .git 或已有 .gitignore 才管，别的地方不乱建。 */
function ensureGitignored(cwd) {
  try {
    const root = String(cwd).replace(/[\\/]+$/, '')
    const gi = `${root}/.gitignore`
    if (!fs.existsSync(`${root}/.git`) && !fs.existsSync(gi)) return
    const t = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : ''
    if (/^\.mu\/$/m.test(t)) return
    const head = t && !t.endsWith('\n') ? `${t}\n` : t
    const pad = head.trim() ? '\n' : ''
    fs.writeFileSync(gi, `${head}${pad}# mu 模式留痕目录\n.mu/\n`, 'utf8')
  } catch {
    /* 写不进就算了，别拦活 */
  }
}

const taskDir = (cwd, id) => `${muRoot(cwd)}/tasks/${id}`
const day = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 留痕文件：有任务单就进任务目录，没有就按天分文件，防止一个文件无限膨胀。 */
function noteFile(cwd, st) {
  if (st?.task?.id) return `${taskDir(cwd, st.task.id)}/notes.md`
  return `${muRoot(cwd)}/notes/${day()}.md`
}

function writeText(dir, name, text) {
  fs.mkdirSync(dir, { recursive: true })
  const file = `${dir}/${name}`
  fs.writeFileSync(file, text, 'utf8')
  return file
}

function appendText(file, text) {
  fs.mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true })
  fs.appendFileSync(file, text, 'utf8')
}

function newTaskId() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `t-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

const textBlock = (t) => [{ type: 'text', text: t }]

export const name = 'dsh-mu-mode'

export const inject = ['systemPrompt', 'tools']

export function apply(ctx, config = {}) {
  if (config.enabled === false) return

  const prompt = typeof config.prompt === 'string' && config.prompt.trim() ? config.prompt : MU_SECTION
  const extra = typeof config.extra === 'string' ? config.extra.trim() : ''
  const text = extra ? `${prompt}\n\n${extra}` : prompt

  ctx.effect(() => ctx.systemPrompt.section({ name: 'mu-mode', order: 12, text }))

  ctx.effect(() => ctx.on('session/created', (session) => {
    const parent = session?.header?.parentSession
    if (typeof parent === 'string' && typeof session?.id === 'string') parentOf.set(session.id, parent)
  }))

  // 用户每轮说的话：豁免 / 否决 / 点头 / 新指令。
  ctx.effect(() => ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    const agentId = agent?.id
    if (typeof agentId !== 'string') return
    const said = textOf(message)
    lastUserText.set(agentId, said)

    const root = rootOf(agentId)
    if (!root) return
    if (EXEMPT.test(said)) {
      const st = ensureState(ctx, agentId, agent)
      if (st) { st.note = { understand: '用户免检', files: [], exempt: true }; st.analysis = null; st.exempt = true; commit(agentId, st) }
      return
    }

    const st = ensureState(ctx, agentId, agent)
    if (!st) return
    if (NO.test(said)) { st.note = null; st.analysis = null; st.exempt = false; commit(agentId, st); return }
    if (isGo(said)) {
      if (st.analysis) { st.analysis.awaiting = false; commit(agentId, st) }
      return
    }
    if (st.analysis && st.analysis.awaiting) { st.analysis = null; commit(agentId, st); return } // 说了别的 = 新事
    if (!CONTINUE.test(said)) { st.note = null; st.analysis = null }
    st.exempt = false
    commit(agentId, st)
  }))

  ctx.effect(() => ctx.on('agent/disposed', ({ agent }) => {
    const agentId = agent?.id
    if (typeof agentId !== 'string') return
    lastUserText.delete(agentId)
    gateState.delete(agentId)
    stateCwd.delete(agentId)
    evidence.delete(agentId)
    for (const [child, parent] of parentOf) if (parent === agentId) parentOf.delete(child)
  }))

  // 真实执行记录：验收报告靠它核对，吹不了牛。（payload 形状两种都吃）
  ctx.effect(() => ctx.on('tools/result', (payload, second) => {
    const exec = payload?.exec ?? payload
    const result = payload?.result ?? second
    const agentId = exec?.agent?.id
    if (typeof agentId !== 'string') return
    const meta = result && typeof result === 'object' ? result.meta : undefined
    const exitCode = meta && typeof meta.exitCode === 'number' ? meta.exitCode : undefined
    const ok = result?.isError !== true && exitCode !== undefined ? exitCode === 0 : result?.isError !== true
    const entry = { name: String(exec?.name ?? ''), command: commandOf(exec?.arguments), ok, exitCode, time: Date.now() }
    const list = evidence.get(agentId) ?? []
    list.push(entry)
    if (list.length > 500) list.shift()
    evidence.set(agentId, list)

    // 派活自动留痕
    if (DISPATCH_TOOLS.has(entry.name)) {
      const st = ensureState(ctx, agentId, exec?.agent)
      const cwd = cwdOf(ctx, exec)
      ensureGitignored(cwd)
      const dir = taskDir(cwd, st?.task?.id ?? 'unfiled')
      appendText(`${dir}/dispatch.md`, `- ${new Date().toISOString()} ${entry.name}: ${entry.command.slice(0, 400)}\n`)
    }
  }))

  attachTools(ctx, config)

  ctx.effect(() => ctx.tools.guard((exec) => {
    if (!WRITE_TOOLS.has(exec?.name)) return undefined
    if (config.restateGate === false) return undefined
    const agentId = exec?.agent?.id
    if (typeof agentId !== 'string') return undefined
    const st = ensureState(ctx, agentId, exec?.agent)
    if (st?.exempt) return undefined

    const target = pathOf(exec.arguments)
    if (!st || (!st.note && !st.analysis && !st.task)) {
      return {
        reason: 'mu 模式留痕门：还没留理解。先调 mu_note（一行：我理解成 X，改这里）或 mu_restate（分析单），再动文件。[mu-trace-missing]',
        info: { name: 'mu-trace', code: 'mu-trace-missing' },
      }
    }
    if (st.analysis && st.analysis.awaiting) {
      return {
        reason: 'mu 模式留痕门：大活已经声明了，等用户点头。先把分析单给用户看，等用户说「可以」再动文件。[mu-trace-awaiting]',
        info: { name: 'mu-trace', code: 'mu-trace-awaiting' },
      }
    }
    // 中活大活：任务单不落地就不许动文件。规则写成文字会被人忘，写成门才不会。
    if (st.analysis && ['中', '大'].includes(st.analysis.size)) {
      if (!st.task) {
        return {
          reason: 'mu 模式留痕门：分析单是「' + st.analysis.size + '」活，还没出任务单。'
            + '先调 mu_task（目标、步骤、验收标准、不能碰什么、文件范围），再动文件。[mu-task-missing]',
          info: { name: 'mu-trace', code: 'mu-task-missing' },
        }
      }
      if (st.task.order < st.analysis.order) {
        return {
          reason: 'mu 模式留痕门：手上这张任务单是这次分析单之前出的，替不了新活。'
            + '重新 mu_task 出一张，再动文件。[mu-task-missing]',
          info: { name: 'mu-trace', code: 'mu-task-missing' },
        }
      }
    }
    if (target && !scopeOf(st).some((declared) => covers(declared, target))) {
      const child = rootOf(agentId) !== agentId
      const dir = String(target).replace(/\\/g, '/').replace(/\/[^/]*$/, '/')
      const hint = child
        ? '子代理不能自己扩范围：回去跟父会话说。'
        : `重新 mu_note，把 ${dir} 写进文件清单（结尾带斜杠=整个目录）或 mu_restate。`
      return {
        reason: `mu 模式留痕门：${target} 不在声明范围内（${scopeOf(st).join('、') || '空'}）。${hint}[mu-trace-out-of-scope]`,
        info: { name: 'mu-trace', code: 'mu-trace-out-of-scope' },
      }
    }
    return undefined
  }))
}

/** 留痕工具与危险门。 */
function attachTools(ctx, config) {
  // 小活：一行理解，不阻塞。
  ctx.effect(() => ctx.tools.register({
    name: 'mu_note',
    description: '小活动文件前留一行理解：我理解成什么、要改哪个文件。不阻塞，只留痕。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        understand: { type: 'string', description: '一行：我理解成 X，改这里。' },
        files: { type: 'array', items: { type: 'string' }, description: '要改的文件路径；目录以 / 或 \\ 结尾。' },
      },
      required: ['understand', 'files'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { file: { type: 'string' }, message: { type: 'string' } },
        required: ['file', 'message'],
      },
      render: (_args, value) => textBlock(String(value?.message ?? '')),
    },
    execute(args, exec) {
      const agentId = exec?.agent?.id
      if (typeof agentId !== 'string') return { file: '', message: '没有会话身份，无法留痕。' }
      if (rootOf(agentId) !== agentId) return { file: '', message: '子代理不能自己留范围：回去跟父会话说。' }
      const files = Array.isArray(args?.files) ? args.files.map(String).filter((v) => v.trim()) : []
      if (files.length === 0) return { file: '', message: '文件清单不能空。' }
      const cwd = cwdOf(ctx, exec)
      ensureGitignored(cwd)
      const st = ensureState(ctx, agentId, exec?.agent)
      const file = noteFile(cwd, st)
      appendText(file, `- ${new Date().toISOString()} [note] ${String(args?.understand ?? '')} → ${files.join('、')}\n`)
      // 范围只加不减：一轮里写 A 再写 B，回头写 A 不该再挨拦。新指令轮次由收件箱那侧清空。
      const old = Array.isArray(st?.note?.files) ? st.note.files : []
      const merged = old.concat(files).filter((v, i, a) => a.findIndex((x) => normPath(x) === normPath(v)) === i)
      if (st) { st.note = { understand: String(args?.understand ?? ''), files: merged }; commit(agentId, st) }
      return { file, message: `已留痕：${String(args?.understand ?? '')}` }
    },
  }))

  // 中活大活：分析单。
  ctx.effect(() => ctx.tools.register({
    name: 'mu_restate',
    description: '中活大活动文件前先出分析单：问题、根因（查不到写「待查」）、方案、文件、验法、档位。'
      + '「大」会停住等用户点头；「中」「小」留痕即开工。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        problem: { type: 'string', description: '我理解你的问题是……' },
        cause: { type: 'string', description: '根因判断；没查到就写「待查，我打算这么查：……」' },
        plan: { type: 'string', description: '打算怎么修，一到两步。' },
        files: { type: 'array', items: { type: 'string' }, description: '要改的文件路径。' },
        verify: { type: 'string', description: '怎么算修好了：跑哪条测试、看哪个页面。' },
        size: { type: 'string', enum: ['小', '中', '大'], description: '小=单文件小改；中=一块逻辑；大=多文件或新东西。' },
      },
      required: ['problem', 'cause', 'plan', 'files', 'verify', 'size'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { awaiting: { type: 'boolean' }, file: { type: 'string' }, message: { type: 'string' } },
        required: ['awaiting', 'file', 'message'],
      },
      render: (_args, value) => textBlock(String(value?.message ?? '')),
    },
    execute(args, exec) {
      const agentId = exec?.agent?.id
      if (typeof agentId !== 'string') return { awaiting: false, file: '', message: '没有会话身份。' }
      const root = rootOf(agentId)
      if (root !== agentId) return { awaiting: true, file: '', message: '子代理不能自己开范围：回去跟父会话说。' }
      const files = Array.isArray(args?.files) ? args.files.map(String).filter((v) => v.trim()) : []
      if (files.length === 0) return { awaiting: false, file: '', message: '文件清单不能空。' }
      const size = ['小', '中', '大'].includes(args?.size) ? args.size : '中'
      const cwd = cwdOf(ctx, exec)
      ensureGitignored(cwd)
      const st = ensureState(ctx, agentId, exec?.agent)
      const file = noteFile(cwd, st)
      appendText(file, `- ${new Date().toISOString()} [${size}] 问题：${args?.problem ?? ''}｜根因：${args?.cause ?? ''}｜方案：${args?.plan ?? ''} → ${files.join('、')}｜验：${args?.verify ?? ''}\n`)
      const awaiting = size === '大'
      if (st) { st.analysis = { problem: String(args?.problem ?? ''), cause: String(args?.cause ?? ''), plan: String(args?.plan ?? ''), files, verify: String(args?.verify ?? ''), size, awaiting, order: nextOrder() }; commit(agentId, st) }
      return {
        awaiting,
        file,
        message: awaiting
          ? `分析单已落盘。${size}活，把问题/根因/方案说给用户，等点头再动文件。`
          : `分析单已落盘（${size}活），可以开工。`,
      }
    },
  }))

  // 任务单。
  ctx.effect(() => ctx.tools.register({
    name: 'mu_task',
    description: '中活大活开工前出任务单：目标、步骤、每步验收标准、不能碰什么、要改哪些文件。写 .mu/tasks/<任务号>/task.md。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '任务号，可省略，省略则按时间生成。' },
        goal: { type: 'string', description: '任务目标，一句话。' },
        steps: { type: 'array', items: { type: 'string' }, description: '实施步骤。' },
        acceptance: { type: 'array', items: { type: 'string' }, description: '验收标准，一条一条。' },
        forbidden: { type: 'array', items: { type: 'string' }, description: '不能碰的东西。' },
        files: { type: 'array', items: { type: 'string' }, description: '允许改的文件范围。' },
      },
      required: ['goal', 'steps', 'acceptance', 'files', 'forbidden'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { id: { type: 'string' }, file: { type: 'string' }, message: { type: 'string' } },
        required: ['id', 'file', 'message'],
      },
      render: (_args, value) => textBlock(String(value?.message ?? '')),
    },
    execute(args, exec) {
      const agentId = exec?.agent?.id
      if (typeof agentId !== 'string') return { id: '', file: '', message: '没有会话身份。' }
      const files = Array.isArray(args?.files) ? args.files.map(String).filter((v) => v.trim()) : []
      if (files.length === 0) return { id: '', file: '', message: '任务必须给文件范围。' }
      const id = typeof args?.id === 'string' && args.id.trim() ? args.id.trim() : newTaskId()
      const steps = Array.isArray(args?.steps) ? args.steps.map(String) : []
      const acceptance = Array.isArray(args?.acceptance) ? args.acceptance.map(String) : []
      const forbidden = Array.isArray(args?.forbidden) ? args.forbidden.map(String) : []
      if (!forbidden.some((v) => v.trim())) {
        return { id: '', file: '', message: '不能碰的东西不能空：写不出边界，通常说明还没想清。' }
      }
      const cwd = cwdOf(ctx, exec)
      ensureGitignored(cwd)
      const md = [
        `# 任务单 ${id}`, '',
        `- 目标：${args?.goal ?? ''}`,
        `- 范围：${files.join('、')}`,
        `- 时间：${new Date().toISOString()}`, '',
        '## 步骤', ...steps.map((s, i) => `${i + 1}. ${s}`), '',
        '## 验收标准', ...acceptance.map((s) => `- [ ] ${s}`), '',
        '## 不能碰', ...(forbidden.length ? forbidden.map((s) => `- ${s}`) : ['- （未声明）']), '',
      ].join('\n')
      const file = writeText(taskDir(cwd, id), 'task.md', md)
      const st = ensureState(ctx, agentId, exec?.agent)
      if (st) { st.task = { id, goal: String(args?.goal ?? ''), steps, acceptance, forbidden, files, order: nextOrder() }; commit(agentId, st) }
      return { id, file, message: `任务单已落盘：${id}` }
    },
  }))

  // 验收报告 + 对账。
  ctx.effect(() => ctx.tools.register({
    name: 'mu_report',
    description: '任务干完必须交验收报告：改了啥、验了啥、真实结果、完成或没完成。'
      + '报告里写的验证命令必须本会话真跑过且退出码 0，对不上会标「没验」。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task: { type: 'string', description: '任务号。' },
        changed: { type: 'array', items: { type: 'string' }, description: '改了哪些文件。' },
        verified: { type: 'array', items: { type: 'string' }, description: '真跑过的验证命令。' },
        result: { type: 'string', enum: ['完成', '没完成', '部分'], description: '结论。' },
        note: { type: 'string', description: '补充说明。' },
      },
      required: ['task', 'changed', 'verified', 'result'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          accepted: { type: 'boolean' }, file: { type: 'string' }, message: { type: 'string' },
          unmatched: { type: 'array', items: { type: 'string' } },
        },
        required: ['accepted', 'file', 'message', 'unmatched'],
      },
      render: (_args, value) => textBlock(String(value?.message ?? '')),
    },
    execute(args, exec) {
      const agentId = exec?.agent?.id
      if (typeof agentId !== 'string') return { accepted: false, file: '', message: '没有会话身份。', unmatched: [] }
      const list = evidence.get(agentId) ?? []
      const verified = Array.isArray(args?.verified) ? args.verified.map(String) : []
      const unmatched = []
      const rows = verified.map((cmd) => {
        const hit = list.find((e) => e.ok && e.command && e.command.includes(cmd))
        if (!hit) unmatched.push(cmd)
        return `| ${cmd} | ${hit ? '真跑过，退出码 0' : '❌ 没验（本会话没跑过或没成功）'} |`
      })
      const changed = Array.isArray(args?.changed) ? args.changed.map(String) : []
      const cwd = cwdOf(ctx, exec)
      ensureGitignored(cwd)
      const st = ensureState(ctx, agentId, exec?.agent)
      const id = String(args?.task ?? st?.task?.id ?? 'unfiled')
      // 改动必须落在任务单范围内：越界的改动，报告不算完成。
      const scope = st?.task && st.task.id === id ? (st.task.files ?? []) : []
      const outside = scope.length ? changed.filter((f) => !scope.some((d) => covers(d, f))) : []
      const accepted = unmatched.length === 0 && outside.length === 0
      const why = [unmatched.length ? '有验证项没对上真实记录，标为「没验」' : '', outside.length ? '有改动超出任务单范围' : ''].filter(Boolean).join('；')
      const md = [
        `# 验收报告 ${id}`, '',
        `- 结论：${args?.result ?? ''}${accepted ? '' : `（${why}）`}`,
        `- 时间：${new Date().toISOString()}`, '',
        '## 改动文件', ...(changed.length ? changed.map((s) => `- ${s}`) : ['- （无）']), '',
        '## 越界改动', ...(outside.length ? outside.map((s) => `- ${s}`) : ['- （无）']), '',
        '## 验证对账', '| 声明的验证 | 核对结果 |', '|---|---|', ...(rows.length ? rows : ['| （未声明） | ❌ 没验 |']), '',
        '## 说明', String(args?.note ?? '（无）'), '',
      ].join('\n')
      const file = writeText(taskDir(cwd, id), 'report.md', md)
      const problems = [
        unmatched.length ? `${unmatched.length} 项没对上真实执行记录，已标「没验」：${unmatched.join('；')}` : '',
        outside.length ? `${outside.length} 个改动超出任务单范围，已标「越界改动」：${outside.join('；')}` : '',
      ].filter(Boolean)
      return {
        accepted,
        file,
        message: accepted ? `验收报告已落盘：${id}` : `验收报告已落盘，但${problems.join('；')}`,
        unmatched,
      }
    },
  }))

  // 危险门。
  if (config.denyDanger === false) return
  ctx.effect(() => ctx.tools.guard((exec) => {
    if (!SHELL_TOOLS.has(exec?.name)) return undefined
    const command = commandOf(exec.arguments)
    if (!command) return undefined
    if (/--dry-run|(?:^|\s)-whatif/i.test(command)) return undefined
    const hit = DANGER_RULES.find(({ rule }) => rule.test(command))
    if (!hit) return undefined
    const agentId = exec.agent?.id
    const said = (typeof agentId === 'string' && lastUserText.get(agentId)) || ''
    if (isGo(said)) return undefined
    return {
      reason: `mu 模式硬门：这条命令会【${hit.what}】，删了回不来。`
        + '先停一下：把要删什么、影响哪里、能不能恢复，说给用户听；用户明确点头后再执行。[danger-blocked]',
      info: { name: 'mu-danger', code: 'danger-blocked' },
    }
  }))
}

