/**
 * dsh-mu-mode — mu 模式
 *
 * 三件事：
 * 1) 往每个会话的系统提示里塞一段固定流程（复述、按档干活、交付带证据、说人话）。
 * 2) 复述门：动文件前必须调 mu_restate 声明「目标 / 要动的文件 / 怎么验 / 档位」。
 *    中活大活要等用户点头，点头后只能改清单里的文件。子代理只能借用父会话点头过的范围。
 * 3) 危险门：递归删除、格式化、git reset --hard 这类不可逆命令，用户没点头就拦。
 *
 * 设计取舍：提示词是软的，模型可能不照做；门是硬的。但门拦太宽会把人烦死，
 * 所以只拦「写文件」和「删了回不来」两类，读、搜、跑测试一律放行。
 */

const MU_SECTION = `# mu 模式（本会话强制流程）

常驻规则，不是可选技能。没人喊它也得照着走。

## 流水线
mu-goal（对目标）→ mu-plan（写方案）→ mu-code（边测边写）→ mu-review（挑毛病）→ mu-ship（交付）
不在链上、随时用：mu-handoff（交接：续接/复盘）、mu-context-audit（瘦身）
全程常开：mu-danger-guard（先问一句）
维护档：mu-skill-maintain（养技能）

## 用几步
- 小活（改 bug、改文案、小调整）：只走 mu-code。
- 中活（加功能、改一块逻辑）：5 步链。
- 大活（说不清的大方向、新项目）：5 步链，mu-plan 里展开深规划。
发现比预想的大就补步骤，比预想的小就跳步。链是菜单，不是管道。

## 复述门（插件硬拦，绕不过去）
动文件之前，先调 mu_restate 说清四件事：目标一句话、要动的文件清单、怎么验、档位（小/中/大）。
- 档位「小」：调用即开工，清单就是范围。
- 档位「中」「大」：调用后停住，等用户点头；点头前 write/edit 全被拦。
- 点头后只能改清单里的文件。要改清单外的东西，重新 mu_restate，重新等点头。
- 子代理没有自己的范围，只借父会话点头过的那份清单。越界就拦，让它回头跟父会话要授权。
- 同一件事只问一次：问过就记着答案，别反复追问。要点头就让用户亲口说一句；ask 工具里点的选项不算点头，别拿它凑数。
- 点头怎么算：明确说「可以」「开干」，或者整句就是「删吧」「改吧」「上」这种短指令。带「别」「不要」的不算，问句也不算。
- 用户说「直接干」「不用问」才算豁免。别自己给自己开豁免。

## 每步交什么
- mu-goal：复述目标 + 问一个最关键的问题。正经任务开头都用；碰删除、清理先走这步。
- mu-plan：任务单 / 深规划 / 实施段 / 按需派活。只出「怎么做、怎么验」，不写代码。
- mu-code：先写会失败的测试，再写最少实现让测试过。不写臆想的防御代码。
- mu-review：四顶帽子（对不对 / 看得懂吗 / 测够吗 / 能更简单吗），只报真问题，标 🔴必须改 / 🟡建议改 / ⚪顺手改。
- mu-ship：干了啥、怎么验的、风险与回退。证据没跑过就写「没验」。交付不等于获准外发。

## 红线
删东西、往外推、发布、花钱、出网——先停下来问一句。用户没明确点头，不许动。
用户点过头，但换了口气（别的路径、别的目标、更大的范围）——重新问。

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

/** 用户明确点头的说法。命中任意一条，复述门放行。 */
const CONSENT = /(可以|没问题|开干|就按这个|就这么干|继续|好的?|行|批准|同意|^对$|^ok$)/i

/** 短指令式点头：整句就是「删吧」「改吧」「上」「干」这种，才算。 */
const SHORT_GO = /^(删|改|上|干|跑|做|修|动|开始|开工|动手|来吧)(掉|吧|了|啊|呢|起来|一下|它|这个)?$/

/**
 * 这句算不算点头。
 * 否决优先：含「别」「不要」就不算，哪怕同时含「可以」。
 * 再看明确词；最后看短指令——整句不超过 6 个字，且整句就是个动词短语。
 */
function isGo(said) {
  if (!said || NO.test(said)) return false
  if (CONSENT.test(said)) return true
  const s = said.trim()
  return s.length <= 6 && SHORT_GO.test(s)
}

/** 否决词：复述门拿它作废清单，危险门拿它拒放行。一份名单，两处共用。 */
const NO = /(不对|不行|不是这个|别这样|别|不要|不用|先别|算了|暂停|停下|停|等等|错了|再想想)/

/** 只是接着上一轮干活，不算新任务，别把清单清掉。 */
const CONTINUE = /^\s*(继续|接着|往下|go|继续吧|就这样)\s*[。.!！]?\s*$/i

/** 用户明说别问：本轮到下一轮用户消息前免门。 */
const EXEMPT = /(直接干|不用问|跳过复述|别问了|直接做|免检)/

/** 可能写文件的工具名。 */
const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'patch', 'apply_patch', 'create_file', 'str_replace_editor'])

/** 可能跑命令的工具名。 */
const SHELL_TOOLS = new Set(['pwsh', 'bash', 'shell', 'terminal'])

/** 每个会话的复述状态：{ goal, files, verify, size, awaiting, exempt } */
const gateState = new Map()
/** 子会话 → 父会话。 */
const parentOf = new Map()
/** 每个 agent 最近一条用户消息的文本，用来判断有没有点头。 */
const lastUserText = new Map()

function textOf(message) {
  const content = message && message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block && block.type === 'text' ? block.text ?? '' : ''))
    .join('\n')
}

function commandOf(args) {
  if (!args || typeof args !== 'object') return ''
  const raw = args.command ?? args.cmd ?? args.script
  return typeof raw === 'string' ? raw : ''
}

/** 工具参数里的文件路径。各家工具字段名不一样，挨个试。 */
function pathOf(args) {
  if (!args || typeof args !== 'object') return ''
  const raw = args.file_path ?? args.path ?? args.filePath ?? args.file ?? args.target
  return typeof raw === 'string' ? raw : ''
}

/** 路径归一：去引号、统一斜杠、小写、去尾部斜杠。相对路径在后面用后缀匹配。 */
function normPath(value) {
  return String(value)
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/** declared 是清单里的一条（末尾带 / 表示整棵子树）。 */
function covers(declared, target) {
  const d = normPath(declared)
  const t = normPath(target)
  if (!d || !t) return false
  const isDir = /[\\/]$/.test(String(declared).trim())
  if (isDir) return t === d || t.startsWith(`${d}/`) || t.includes(`/${d}/`)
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

function stateOf(agentId) {
  const root = rootOf(agentId)
  return root ? gateState.get(root) : undefined
}

/**
 * Config 模式：设置页按它出表单，加载器按它校验 row.config。
 *
 * 容错是故意的：本地 link 装法下，从真实路径解析不到 `@deepseek-ai/schemastery`，
 * 硬 import 会让整个插件起不来、门全没。解析不到就不导出 Config，插件照常跑，
 * 只是没有表单——比插件挂了强。
 */
const schema = await import('@deepseek-ai/schemastery')
  .then((m) => m.default)
  .catch(() => undefined)

function buildConfig(s) {
  if (!s) return undefined
  return s.object({
    enabled: s.boolean().default(true),
    restateGate: s.boolean().default(true),
    denyDanger: s.boolean().default(true),
    prompt: s.string().default(''),
    extra: s.string().default(''),
  })
}

export const Config = buildConfig(schema)

export const name = 'dsh-mu-mode'

export const inject = ['systemPrompt', 'tools']

export function apply(ctx, config = {}) {
  const enabled = config.enabled !== false
  if (!enabled) return

  const prompt = typeof config.prompt === 'string' && config.prompt.trim()
    ? config.prompt
    : MU_SECTION
  const extra = typeof config.extra === 'string' ? config.extra.trim() : ''
  const text = extra ? `${prompt}\n\n${extra}` : prompt

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'mu-mode',
    order: 12,
    text,
  }))

  // 记父子关系：子代理没有自己的授权，范围一路查到根会话。
  ctx.effect(() => ctx.on('session/created', (session) => {
    const parent = session?.header?.parentSession
    if (typeof parent === 'string' && typeof session?.id === 'string') parentOf.set(session.id, parent)
  }))

  // 用户每轮说的话：复述门靠它判断「点头了没」。
  ctx.effect(() => ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    const agentId = agent?.id
    if (typeof agentId !== 'string') return
    const said = textOf(message)
    lastUserText.set(agentId, said)

    const root = rootOf(agentId)
    if (EXEMPT.test(said)) {
      if (root) gateState.set(root, { goal: '', files: [], verify: '', size: '小', awaiting: false, confirmed: true, exempt: true })
      return
    }

    const st = root ? gateState.get(root) : undefined
    if (!st) return

    if (NO.test(said)) { gateState.delete(root); return }
    if (isGo(said)) { st.awaiting = false; st.confirmed = true; return }
    if (st.awaiting) { gateState.delete(root); return } // 说了别的 = 新事，得重新声明
    st.exempt = false
    if (!CONTINUE.test(said)) gateState.delete(root)
  }))

  ctx.effect(() => ctx.on('agent/disposed', ({ agent }) => {
    const agentId = agent?.id
    if (typeof agentId !== 'string') return
    lastUserText.delete(agentId)
    gateState.delete(agentId)
    for (const [child, parent] of parentOf) if (parent === agentId) parentOf.delete(child)
  }))

  // ---- 复述门 ----
  if (config.restateGate !== false) {
    ctx.effect(() => ctx.tools.register({
      name: 'mu_restate',
      description: '动文件前先声明要干什么。写清目标、要改的文件清单、怎么验、多大档。'
        + '「小」= 声明完直接干；「中」「大」= 声明完停住等用户点头，点头前写文件会被拦。'
        + '已经声明过就不必重复；要改清单外的文件，再调一次。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          goal: {
            type: 'string',
            description: '一句话：要做什么、解决什么问题。像跟人说人话，别抄需求原文。',
          },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: '要改的文件路径清单。整棵目录以 / 或 \\ 结尾。',
          },
          verify: {
            type: 'string',
            description: '怎么算成：跑哪条测试、看哪个页面、比什么。',
          },
          size: {
            type: 'string',
            enum: ['小', '中', '大'],
            description: '小 = 单文件小改；中 = 改一块逻辑；大 = 多文件或新东西。',
          },
        },
        required: ['goal', 'files', 'verify', 'size'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            awaiting: { type: 'boolean' },
            message: { type: 'string' },
          },
          required: ['awaiting', 'message'],
        },
        render(_args, value) {
          return [{ type: 'text', text: String(value?.message ?? '') }]
        },
      },
      execute(args, exec) {
        const agentId = exec?.agent?.id
        if (typeof agentId !== 'string') {
          return { awaiting: false, message: '没有会话身份，无法登记复述。' }
        }
        const files = Array.isArray(args?.files) ? args.files.map(String).filter((v) => v.trim()) : []
        if (files.length === 0) {
          return { awaiting: false, message: '文件清单不能是空的。要改哪些文件，一条条列出来。' }
        }
        const size = args?.size === '小' || args?.size === '中' || args?.size === '大' ? args.size : '中'
        const root = rootOf(agentId)
        if (root !== agentId) {
          return { awaiting: true, message: '子代理不能自己开范围：这条登记不算。回去跟父会话说，让父会话调 mu_restate 并请用户点头。' }
        }
        gateState.set(root, {
          goal: String(args?.goal ?? ''),
          files,
          verify: String(args?.verify ?? ''),
          size,
          awaiting: size !== '小',
          confirmed: size === '小',
          exempt: false,
        })
        const list = files.join('、')
        return {
          awaiting: size !== '小',
          message: size === '小'
            ? `复述已登记（小活，直接开工）。范围：${list}`
            : `复述已登记（${size}活）。范围：${list}。现在停住，把这段说给用户听，等用户点头再动文件。`,
        }
      },
    }))

    ctx.effect(() => ctx.tools.guard((exec) => {
      if (!WRITE_TOOLS.has(exec?.name)) return undefined
      const agentId = exec?.agent?.id
      if (typeof agentId !== 'string') return undefined
      const st = stateOf(agentId)
      if (st?.exempt) return undefined
      if (!st) {
        return {
          reason: 'mu 模式复述门：还没声明要改什么。先调 mu_restate，写清目标、文件清单、怎么验、档位，再来动文件。[mu-restate-missing]',
          info: { name: 'mu-restate', code: 'mu-restate-missing' },
        }
      }
      if (st.awaiting) {
        return {
          reason: 'mu 模式复述门：已经声明了，但用户还没点头。停住，把清单给用户看，等用户说「可以」再动文件。[mu-restate-awaiting]',
          info: { name: 'mu-restate', code: 'mu-restate-awaiting' },
        }
      }
      const target = pathOf(exec.arguments)
      if (target && !st.files.some((declared) => covers(declared, target))) {
        const parent = rootOf(agentId) !== agentId
        return {
          reason: `mu 模式复述门：${target} 不在已确认的清单里（清单：${st.files.join('、')}）。`
            + (parent
              ? '子代理不能自己扩范围：停手，把这个文件报给父会话，让父会话重新声明并请用户点头。[mu-restate-out-of-scope]'
              : '要改它，重新调 mu_restate 把范围写进去，等用户点头。[mu-restate-out-of-scope]'),
          info: { name: 'mu-restate', code: 'mu-restate-out-of-scope' },
        }
      }
      return undefined
    }))
  }

  // ---- 危险门 ----
  if (config.denyDanger === false) return

  ctx.effect(() => ctx.tools.guard((exec) => {
    if (!SHELL_TOOLS.has(exec.name)) return undefined
    const command = commandOf(exec.arguments)
    if (!command) return undefined

    // 干跑不拦：--dry-run / -WhatIf 只是演一遍，不真删。
    if (/--dry-run|(?:^|\s)-whatif/i.test(command)) return undefined

    const hit = DANGER_RULES.find(({ rule }) => rule.test(command))
    if (!hit) return undefined

    const agentId = exec.agent?.id
    const said = (typeof agentId === 'string' && lastUserText.get(agentId)) || ''
    if (isGo(said)) return undefined

    return {
      reason: `mu 模式硬门：这条命令会【${hit.what}】，删了回不来。`
        + '先停一下：把要删什么、影响哪里、能不能恢复，说给用户听；用户明确点头后再执行。'
        + '不要换个写法绕过去。[danger-blocked]',
      info: { name: 'mu-danger', code: 'danger-blocked' },
    }
  }))
}
