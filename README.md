# dsh-mu-mode（mu 模式：万事留痕）

把 `change` 仓库那套干活流程做成常驻插件：每个会话自动带，不用喊技能。核心不是「多问」，是**每步留痕、做完能对账**。

## 干四件事

1. **常驻提示段**：mu 流水线压在每个会话上。
2. **留痕门**：动文件前必须留一条理解（小活一行、中活大活分析单），只许改声明过的文件。
3. **落盘**：任务单 / 派发 / 验收报告写进项目根 `.mu/`。
4. **对账**：验收报告里的验证命令必须本会话真跑过且退出码 0，对不上标「没验」。

## 四个工具

| 工具 | 用在哪 | 落什么 |
|---|---|---|
| `mu_note` | 小活（改一行、改文案、改错字） | 一行「我理解成 X」→ `.mu/notes.md` |
| `mu_restate` | 中活大活 | 分析单：问题 / 根因 / 方案 / 文件 / 验法 / 档位 |
| `mu_task` | 中活大活开工前 | 任务单 → `.mu/tasks/<号>/task.md` |
| `mu_report` | 每个任务收工 | 验收报告 → `.mu/tasks/<号>/report.md` |

派活不用单独调工具：只要跑 `subagent` / `subagent_fork` / `workflow`，插件自动往 `.mu/tasks/<号>/dispatch.md` 记一条。

## 文件长这样

```
.mu/
├── notes/
│   └── 2026-12-10.md            # 没任务单时的理解条流水，按天分文件
└── tasks/
    └── t-20261210-104500/
        ├── task.md              # 目标 / 步骤 / 验收标准 / 不能碰
        ├── notes.md             # 有任务时，理解条进这里
        ├── dispatch.md          # 派活记录
        └── report.md            # 验收报告（带对账表）
```

理解条不会全塞一个文件：有任务单就进任务目录，没有就按天分文件。

## 对账怎么生效

插件监听每次工具执行，记下命令、退出码、时间。写验收报告时：

```js
mu_report({ task, changed: [...], verified: ['pnpm test'], result: '完成' })
```

`verified` 里每条命令都去核对：本会话真跑过吗？退出码 0 吗？

- 对得上 → 报告里写「真跑过，退出码 0」
- 对不上 → 报告里写「❌ 没验」，返回 `accepted: false`，并列出没对上的命令

所以「应该能跑」「我加了测试但没跑」都登记失败。

## 门（只有这几条）

- 没留痕就 `write` / `edit` → 拦（`mu-trace-missing`）
- 改声明范围外的文件 → 拦（`mu-trace-out-of-scope`）
- 大活分析单还没点头 → 拦（`mu-trace-awaiting`）
- 危险命令：`rm -rf`、`Remove-Item -Recurse`、`git reset --hard`、`git clean -f`、`rd /s`、`del /f`、格式化、关机、`DROP DATABASE` → 用户这轮没点头就拦（`danger-blocked`）

中小活留痕即开工，**不等点头**。

## 点头怎么算

- 明确：可以 / 没问题 / 开干 / 就按这个 / 继续 / 好 / 行 / 批准 / 同意 / 对 / ok
- 短指令：整句就是「删吧」「改吧」「上」「干」「开工」这类（≤6 字、整句动词）
- 否决词优先：带「别」「不要」「不用」「先别」「算了」「停」的一律不算点头
- 豁免：「直接干」「不用问」「跳过复述」→ 本轮免门

## 配置

条目 id `mu-mode`（加载器里 `include:mu-mode`）：

```yaml
- id: mu-mode
  config:
    enabled: true         # 整个插件关掉
    restateGate: false    # 只关留痕门，危险门留着
    denyDanger: false     # 只关危险门
    prompt: |             # 整段替换提示文字
      ...
    extra: ''             # 追加到提示段末尾
```

## 模式（preset）从哪来

- 下拉里每一项都是 `@deepseek-ai/dsh-agent-preset` 的一行声明，组合是整份替换，不是增量。
- registry 不扫描目录，只能靠 bundle 补丁插入声明行。
- 本包插了 `preset-mu`（id=mu、order=50、组合抄内置 standard 的 24 行工具）。
- 加改预设要重启 DSH 桌面；插件本体的提示段和门改完重载即可。
- 风险：组合是抄 standard 的静态副本，DSH 升级后不会自动跟。

## 装法 / 重载

源码 `C:\Users\spark\dsh-plugins\mu-mode`，以 `link:` 挂在 `desktop` profile。改完源码重载：

```
plugin_manager set_plugin(target="include:mu-mode", enabled=false)
plugin_manager set_plugin(target="include:mu-mode", enabled=true)
```

## 测试

```
cd C:\Users\spark\dsh-plugins\mu-mode
node --test
```

20 例：留痕门 5（无痕拦 / note 放行 / 越界 / 分析单中活放行 / 大活等点头）、点头 3（可以 / 改吧 / 不行作废）、指令切换 3（新指令作废 / 继续保留 / 直接干免门）、子代理 3、任务单 1、验收对账 2（假证据拒 / 真证据认）、派活留痕 1、危险门 1、只读放行 1。
