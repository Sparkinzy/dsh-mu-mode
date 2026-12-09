# dsh-mu-mode（mu 模式）

把 `change` 仓库那套干活流程（9 个入口）做成常驻插件。装上以后每个会话自动带，不用喊技能、不靠模型自觉。

## 干三件事

1. **常驻提示段**：每个会话的系统提示里多一段「mu 模式」，写死流水线和每步产出。
2. **复述门（硬拦）**：动文件前先 `mu_restate` 声明目标 / 清单 / 怎么验 / 档位；中活大活得等用户点头；只许改清单里的文件。
3. **危险门（硬拦）**：`rm -rf`、`Remove-Item -Recurse`、`git reset --hard`、`git clean -f`、`rd /s`、`del /f`、格式化、关机、`DROP DATABASE` 这类删了回不来的，用户这轮没点头就拦。

## 流水线

`mu-goal → mu-plan → mu-code → mu-review → mu-ship`

小活只走 `mu-code`；中活大活走 5 步。随时可用：`mu-handoff`（交接）、`mu-context-audit`（瘦身）；全程常开 `mu-danger-guard`；维护档 `mu-skill-maintain`。

## 复述门

工具名 `mu_restate`，四件事：

```
mu_restate({
  goal:   "一句话：要做什么、解决什么问题",
  files:  ["src/Edit.tsx", "src/auth/"],   // 目录以 / 或 \ 结尾 = 整棵子树
  verify: "跑 pnpm test src/Edit",
  size:   "小" | "中" | "大",
})
```

- **小**：登记完直接开工，清单就是范围。
- **中 / 大**：登记完停住，把清单说给用户听，等点头；点头前 `write` / `edit` 全拦。
- 点头后只能改清单里的文件；要扩范围，重新 `mu_restate`，重新等点头。
- 同一件事只问一次：问过就记着答案，别反复追问。要点头就让用户亲口说一句；ask 工具里点的选项不算点头，别拿它凑数。
- 用户下一条消息决定清单命运：点头词 → 保留或解锁；「不行」→ 作废；说别的 → 作废，得重新声明；「继续」→ 保留。

三个拒绝码（拒绝信息里带方括号码，方便查日志）：

| 码 | 意思 |
|---|---|
| `mu-restate-missing` | 还没声明就动文件 |
| `mu-restate-awaiting` | 声明了但用户没点头 |
| `mu-restate-out-of-scope` | 动了清单外的文件 |

### 子代理不能自己开范围

子代理没有自己的授权，范围一路查到根会话：

- 根会话没声明 → 子代理写文件全拦；
- 根会话声明「中」 → 父点头前子代理也写不了；
- 父点头后 → 子代理借用同一份清单，清单外照拦；
- 子代理自己调 `mu_restate` → 硬拒：「子代理不能自己开范围：这条登记不算。」

真机验过（2026-12-09，子代理 gate-probe2）：write 被拒 `[mu-restate-missing]` → 自己调 `mu_restate` 被拒 → 再 write 还是被拒。

### 三种放行

- 点头词：可以 / 没问题 / 开干 / 就按这个 / 就这么干 / 继续 / 好 / 行 / 批准 / 同意 / 对 / ok
- 豁免词：直接干 / 不用问 / 跳过复述 / 别问了 / 直接做 / 免检（本轮免门，下条用户消息恢复）
- 干跑：`--dry-run`、`-WhatIf` 只放危险门，不放复述门

## 危险门

- 只看 `pwsh` / `bash` / `shell` / `terminal`；
- 用户这轮说了点头词 → 放行；
- 命中危险正则 → 拦，提示先问。

已知误伤：命令字符串里出现关键词也拦（写测试用例、写正则时）。换个写法绕开字符串本身。

## 模式（preset）从哪来

- 模式下拉里的每一项，都是 `@deepseek-ai/dsh-agent-preset` 的一行声明；组合是整份替换，不是增量。
- 不能靠目录扫描：registry 文档明确「不扫描目录，也不接受 preset 路径」。要加模式，只能在 bundle 补丁里插一行声明。
- 本包的 `cordis.patch.yml` 插了 `preset-mu`：id=mu、order=50、组合照抄内置 standard 的 24 行工具。
- 注册表在启动时枚举声明，所以**新增或改预设要重启 DSH 桌面**；插件本体的提示段和硬门改完重载即可。
- 风险：组合是抄 standard 的静态副本。DSH 升级后内置 standard 变了，mu 模式不会自动跟；要跟就重新从 `@deepseek-ai/dsh-web-app/presets/standard.patch.yml` 复制一份。

## 配置

条目 id `mu-mode`（加载器里 `include:mu-mode`），在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
- id: mu-mode
  config:
    enabled: true         # 整个插件关掉
    restateGate: true     # 只关复述门，提示段和危险门留着
    denyDanger: true      # 只关危险门
    prompt: |             # 整段替换提示文字
      ...
    extra: ''             # 追加到提示段末尾
```

这些键同时声明在 `lib/index.js` 的 `export const Config` 里（schemastery 模式）：加载器按它校验 `config`，设置页按它出表单。schema 包解析不到时该导出为空，功能不受影响。

救急：宿主会话里 `mu_restate` 没进工具清单时（老会话中途装插件），复述门会把写入卡死——把 `restateGate` 设 `false` 重启，或者开新会话。

## 装法

要求 DSH `^0.2.3-alpha.2`（写在 `package.json` 的 `engines.dsh` 里，版本不对会被拒装）。

**一、从 GitHub 装**（别人装这个）

插件页 →「添加插件」，填：

```
git+https://github.com/Sparkinzy/dsh-mu-mode.git
```

或走工具：`plugin_manager` 的 `install_bundle(target="git+https://github.com/Sparkinzy/dsh-mu-mode.git")`。

**二、从本地目录装**（自己改代码时用）

```
plugin_manager install_bundle(target="C:\Users\spark\dsh-plugins\mu-mode")
```

以 `link:` 方式挂进 `desktop` profile，改完源码重载：

```
plugin_manager set_plugin(target="include:mu-mode", enabled=false)
plugin_manager set_plugin(target="include:mu-mode", enabled=true)
```

**三、clone 下来再按二装**

```
git clone https://github.com/Sparkinzy/dsh-mu-mode.git
```

装完要**重启 DSH 桌面**：`preset-mu` 是启动时枚举的预设声明，只重载插件不够。

卸载：`dsh plugin remove dsh-mu-mode`。

## 已知边界（不骗人）

- 门只管 `write` / `edit` / `patch` 这类文件工具；`pwsh` 里 `Set-Content` 写文件绕得过去。要堵得靠 shell 命令解析，成本高、误伤大，先不堵。
- 语义跑偏（改对文件、改错逻辑）文件级门拦不住；靠 `mu-review` 和父会话看 diff。
- 子代理改了什么，父会话不会自动收到通知；靠 `git status` / `git diff` 看。
- 只在插件加载后的会话里生效。

## 测试

```
cd C:\Users\spark\dsh-plugins\mu-mode
node --test
```

27 例全绿：提示段注册、复述门 16 种场景（未声明 / 等点头 / 点头 / 拒绝 / 越界 / 目录子树 / 相对路径 / 豁免 / 新指令 / 继续 / 子代理四种）、危险门（强删拦、干跑放行、读和跑测试放行、`git clean -fdx` 拦）。

## 真机记录

- 2026-12-09：父会话直接 `edit` 被门拦（`[mu-restate-missing]`），证明门在真实工具层生效。
- 2026-12-09：子代理自授权被拒、再写仍被拦，证明链式授权闭合。
