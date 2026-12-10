# dsh-mu-mode

DeepSeek Harness 插件：把「先留痕、再动手、做完对账」压进每个会话。

不是提醒模型要做好人，是拿工具门拦住不守规矩的动作：

- 没留理解就改文件 → 拦
- 改声明范围外的文件 → 拦
- 验收报告写了没跑过的命令 → 登记失败，标「没验」

版本 0.1.0 · MIT · 装在 `desktop` profile

---

## 装

```bash
# 首次安装：把源码目录挂进 profile（我这边就是这么装的）
plugin_manager install_bundle(target="link:C:/Users/spark/dsh-plugins/mu-mode")

# 改完源码重载，不用重装
plugin_manager set_plugin(target="include:mu-mode", enabled=false)
plugin_manager set_plugin(target="include:mu-mode", enabled=true)

# 卸载
plugin_manager remove_bundle(target="dsh-mu-mode")
```

装完开新会话生效；当前会话看系统提示里有没有 `mu 模式（万事留痕）` 那段。

---

## 它拦什么、放什么

| 场景 | 行为 |
|---|---|
| 没留痕就 `write` / `edit` | 拦，返回 `mu-trace-missing` |
| 改声明范围外的文件 | 拦，返回 `mu-trace-out-of-scope` |
| 大活分析单还没点头 | 拦，返回 `mu-trace-awaiting` |
| 小活、中活留了痕 | 直接放行，不等点头 |
| `rm -rf` / `Remove-Item -Recurse` / `git reset --hard` / `git clean -f` / `rd /s` / `del /f` / 格式化 / 关机 / `DROP DATABASE` | 用户这轮没点头就拦，返回 `danger-blocked` |
| 读文件、搜代码、跑测试 | 一律放行 |

子代理不带自己的授权：只能用父会话留痕过的范围，越界拦；它自己调 `mu_note` / `mu_restate` 会被拒。

---

## 四个工具

| 工具 | 什么时候用 | 落哪 |
|---|---|---|
| `mu_note` | 小活（改一行、改文案、改错字） | 一行「我理解成 X」→ `.mu/notes/<日期>.md` |
| `mu_restate` | 中活、大活 | 分析单：问题 / 根因 / 方案 / 文件 / 验法 / 档位 |
| `mu_task` | 中活大活开工前 | 任务单 → `.mu/tasks/<任务号>/task.md` |
| `mu_report` | 每个任务收工 | 验收报告 → `.mu/tasks/<任务号>/report.md` |

派活不用单独调工具：跑 `subagent` / `subagent_fork` / `workflow`，插件自动往 `.mu/tasks/<任务号>/dispatch.md` 记一条。

### 例子

```js
mu_note({
  understand: '我理解成：把按钮的权限判断从 role 换成 can(delete)',
  files: ['src/Edit.tsx'],
})

mu_restate({
  problem: '没权限的人也能看到删除按钮',
  cause: '判断写成了 user.role === "admin"',
  plan: '换成 can("delete")，补一条无权限用例',
  files: ['src/Edit.tsx', 'src/Edit.test.tsx'],
  verify: 'pnpm test src/Edit',
  size: '中',
})
```

---

## `.mu` 目录

```
.mu/
├── notes/
│   └── 2026-12-10.md          # 没任务单时的理解条流水，按天分文件
└── tasks/
    └── t-20261210-104500/
        ├── task.md            # 目标 / 步骤 / 验收标准 / 不能碰
        ├── notes.md           # 有任务时，理解条进这里
        ├── dispatch.md        # 派活记录
        └── report.md          # 验收报告，带对账表
```

- 理解条不会全塞一个文件：有任务进任务目录，没任务按天分。
- `.mu/` 会自动进项目 `.gitignore`（目录里有 `.git` 或已有 `.gitignore` 时），不用手动加。

---

## 验收对账

插件监听每次工具执行，记下命令、退出码、时间。交报告时逐条核对：

```js
mu_report({
  task: 't-20261210-104500',
  changed: ['src/Edit.tsx'],
  verified: ['pnpm test src/Edit'],
  result: '完成',
})
```

- 命令本会话真跑过、退出码 0 → 报告里写「真跑过，退出码 0」
- 没跑过或没过 → 报告里写「❌ 没验」，返回 `accepted: false`，并列出没对上的命令

所以「应该能跑」「我加了测试但没跑」都登记失败。

---

## 点头怎么算

- 明确：可以 / 没问题 / 开干 / 就按这个 / 继续 / 好 / 行 / 批准 / 同意 / 对 / ok
- 短指令：整句就是「删吧」「改吧」「上」「干」「开工」这类（不超过 6 字、整句是个动词）
- 否决优先：带「别」「不要」「不用」「先别」「算了」「停」的一律不算点头，哪怕同句有「可以」
- 豁免：「直接干」「不用问」「跳过复述」→ 本轮免门
- `ask_user_question` 里点的选项不算点头：只认你亲口说的消息

---

## 配置

条目 id `mu-mode`，加载器里是 `include:mu-mode`；在 profile 的 `cordis.patch.yml` 覆盖：

```yaml
- id: mu-mode
  config:
    enabled: true         # false = 整个插件关掉
    restateGate: false    # 只关留痕门，危险门留着
    denyDanger: false     # 只关危险门
    prompt: |             # 整段替换提示文字
      ...
    extra: ''             # 追加到提示段末尾
```

---

## 模式下拉里的「mu 模式」怎么来的

模式下拉里每一项都是 `@deepseek-ai/dsh-agent-preset` 的一行声明，组合整份替换、不做增量。registry 不扫描目录，所以只能靠 bundle 补丁插声明行。

本包插了 `preset-mu`（`id: mu`、`order: 50`、组合照抄内置 standard 的 24 行工具）。

- 加改预设要重启 DSH 桌面；插件本体的提示段和门改完重载即可。
- 风险：组合是抄 standard 的静态副本，DSH 升级后不会自动跟。要跟就重新抄一份。

---

## 已知边界

1. **只管文件工具**：`pwsh` 里 `Set-Content` 写文件绕得过去。堵它要解析 shell 命令，误伤大，先不堵。
2. **证据按会话算**：验收只认本会话、本 agent 的执行记录。子代理跑的命令不算父会话的证据；要么子代理自己交报告，要么父会话补跑。
3. **命令匹配是「包含」**：`verified` 写太笼统会误判（写 `test` 会匹配任何含 test 的命令）。写全整条命令。

---

## 测试

```bash
cd C:/Users/spark/dsh-plugins/mu-mode
node --test
```

24 例：留痕门（无痕拦 / note 放行 / 越界 / 中活放行 / 大活等点头）、点头（可以 / 改吧 / 不行作废）、指令切换（新指令作废 / 继续保留 / 直接干免门）、子代理（自己留痕被拒 / 借父范围 / 越界）、任务单、验收对账（假证据拒 / 真证据认）、派活留痕、危险门、只读放行、notes 分文件、`.gitignore` 自动补（有 `.git` 才补）。
