# Team SDD Core

`@zbp/sdd` 是面向团队的受治理研发工作流：Agent 负责完成产物，Core 负责 Gate、审批、状态和事件审计。它可用于 Node、Java、Go、Python、.NET 等工程。能读取项目文件、运行终端命令的 Agent 可使用通用入口；Claude Code、CodeBuddy 与 Codex 可选装原生命令，Cursor 可选装项目规则和 MCP。

本页面向业务项目使用者。维护、测试和 Nexus 发布请阅读 [MAINTAINERS.md](./MAINTAINERS.md)。

## 1. 首次安装

需要 Node.js 22.12 或更高版本，并能访问团队 Nexus。首次使用时，在个人 `~/.npmrc` 配置一次团队 Registry：

```ini
@zbp:registry=https://nexus.zyzbp.cn/repository/npm-group/
```

### 通用安装（推荐）

在目标项目根目录只运行一次，不必先选 Agent：

```bash
npx @zbp/sdd init --install
```

没有 `package.json` 时，会自动创建最小私有清单。命令会初始化 Core、安装本地 CLI，并把共享指引放到 `.agents/skills/`。入口是 `.agents/skills/team-sdd/SKILL.md`；默认同时包含需求、设计、Spec 拆分，以及一站式和消息引擎接入资料。不需要正元平台接入 Skill 时，可传 `--skills core`（或按需指定 `--skills zbp-aio-integration` / `zbp-message-integration`）。安装不会自动配置 MCP 或宿主插件，也不代表当前 Agent 已加载 Skill。

打开项目后可以对 Agent 说：**“读取 `.agents/skills/team-sdd/SKILL.md`，按 Team SDD 为这份需求开始交付。”** 已有交付就说“继续 `DLV-001`，告诉我当前阶段、阻塞原因和可打开的产物”。不自动识别 `.agents/skills/` 的宿主，只要能读取该路径、访问项目并运行命令，也可以手动加载。更换 Agent 时使用同一个项目和 Delivery ID，无需重复建单或审批。

不使用 Agent 时也能在终端查看状态和下一步：

```bash
npx sdd next DLV-001
```

默认推荐 `native`，不需要 Superpowers；仍须由开发者确认执行方式。独立审查门禁不变：当前宿主不支持独立审查时，可以先完成允许的步骤，再换到支持该能力的宿主继续同一交付。

### 可选：配置宿主原生命令与 MCP

首次安装也可直接选择以下宿主，结果会同时包含共享 Skill。已经通用安装的项目，改用 `npx sdd agents sync --agents <宿主>`；Codex 按需加 `--register-codex`。配置完成后重新打开项目，实际运行状态命令以确认宿主已加载。

### Claude Code

```bash
npx @zbp/sdd init --agents claude --install
```

重新打开项目后即可使用 `/sdd:new`、`/sdd:next` 等命令。安装器还会将运行时写保护 `PreToolUse` Hook 无损合并到 `.claude/settings.json`，实时拦截直接编辑 `.sdd/` 与 `delivery.yaml`。

### CodeBuddy

```bash
npx @zbp/sdd init --agents codebuddy --install
```

重新打开项目后即可使用 `/sdd:new`、`/sdd:next` 等命令。

### Codex

```bash
npx @zbp/sdd init --agents codex --install --register-codex
```

重新打开项目后即可使用 `/sdd-new`、`/sdd-next` 等命令。Codex 使用连字符形式。

### Cursor

```bash
npx @zbp/sdd init --agents cursor --install
```

安装器会写入 `.cursor/rules/team-sdd.mdc` 并将 `team-sdd` 无损合并到 `.cursor/mcp.json`。

### 更新 Team SDD

在项目根目录更新包，再同步共享 Skill：

```bash
npm install -D @zbp/sdd@latest
```

```bash
npx sdd agents sync
```

已装原生入口的项目，给同步命令加 `--agents claude`、`--agents codebuddy`、`--agents codex`、`--agents cursor` 或 `--agents all`，同步后重新打开对应 Agent。同步不会重置已有项目配置、交付和审批。卸载单个宿主适配器可使用 `npx sdd agents remove --agents <宿主>`；切换 `--skills core` 后清理旧的受管领域 Skill 文件可使用 `npx sdd agents prune`（遇到用户修改过的文件会拒绝删除）。

如果项目曾手动安装 `zbp-aio-integration` 或 `zbp-message-integration`，同步前先备份自定义内容，并与新版包内的 Skill 及引用文件比对。选择采用官方版本后，将同路径文件对齐到包内版本，再执行同步。安装器会登记内容一致的文件，遇到内容不同的未管理文件会停止同步，并提示 `Refusing to overwrite user-modified Agent file`。

## 2. 完成第一个 Delivery

在你常用的 Agent 中打开**已安装 Team SDD 的项目根目录**，然后在聊天框里直接说你要做什么。**首次使用不用记斜杠命令，也不需要配置 MCP**；只要 Agent 能读写项目文件并运行终端命令，就可以通过共享 Skill 和本地 CLI 工作。如果宿主没有自动发现 Skill，在消息里明确让它读取 `.agents/skills/team-sdd/SKILL.md`。

### 1. 用自然语言创建交付

下面以改造已有会员列表为例。把示例需求换成你的业务描述或 PRD 路径，Delivery 编号也可以换成你自己的：

> 请读取 `.agents/skills/team-sdd/SKILL.md`。为现有会员列表新增 CSV 导出，创建交付 `DLV-001`。只导出当前筛选条件下用户有权限查看的会员，包含姓名和状态两列。先写需求草案；有影响范围或验收的问题就先问我。告诉我当前阶段和需求文件的项目相对路径，先不要审批或提交推进。

Agent 会创建 `DLV-001`，并在需求阶段编写 `requirement.md`。如果导出范围、空结果行为或字段权限还不明确，先在聊天里回答，再看更新后的草案。回复里应能看到可复制的产物路径，例如 `sdd/deliveries/DLV-001/requirement.md`；链接点不了，也可以从项目根目录按路径打开。

### 2. 审批当前版本，再继续

由有权限的需求负责人查看定稿后，在聊天中明确授权，例如：

> 我已核对 `DLV-001` 的当前需求版本，同意批准；请以「你的实际姓名」记录审批。如果还缺人工决定，请告诉我需要谁确认什么。

这是已有项目的功能变更，还需要有权作决定的人明确**是否需要技术设计**并给出理由。若该负责人确实判断不需要设计，可以这样说：

> 我确认 `DLV-001` 不需要单独做技术设计，因为只复用现有列表的筛选和权限规则，不改变接口契约或数据模型。请以「你的实际姓名」记录这个决定，并在确认需求审批仍有效后提交需求。

**审批不等于提交，查看草案也不等于审批。** 以上理由只是示例，按实际情况判断；如果是新应用，技术设计不能跳过。

### 3. 继续同一个 Delivery

可以在同一会话继续，也可以让另一个 Agent 打开同一个项目后说：

> 请继续已有交付 `DLV-001`。先查看当前阶段、已有审批和阻塞项；不要重新建单，也不要重复请求仍有效的审批。执行当前允许的下一步，并告诉我做了什么、产物路径和接下来需要谁处理什么。

后续按门禁完成设计（如适用）、Spec 拆分、计划、实现和检查，再用状态确认是否到达 `DONE`。遇到需要人工审批、执行方式选择或独立审查的步骤，按 Agent 给出的说明处理，不跳过门禁。只想看进度时，可以说“只查看 `DLV-001` 的状态，不修改任何文件”。

需要固定命令、写脚本或排障时，再看[命令参考](#命令参考)。

## 3. Team SDD 工作流、治理与自定义

核心流程遵循 PRD：

```text
Requirement → Technical Design（按类型/人工决定） → Spec Pack → Plan → Code → Check → Done
```

`APPLICATION_INIT` 必须经过 Technical Design。`FEATURE_CHANGE` 需要由人记录 Design Decision；只有明确决定“不需要”时才跳过 Design。Agent 可以分析、写产物、执行代码和测试；Engine 才能校验 Gate、保存事件并推进状态；Human Gate 只发生在 Requirement、Design、Spec Split 三处。

| 环节 | 主要产物 | 通过条件 | 常用动作 |
|---|---|---|---|
| Requirement | `requirement.md` | Source、Scope、无阻塞问题、Baseline、人工审批 | `template requirement`、`approve`、`submit` |
| Technical Design | `design.md` | 必填设计章节、需求覆盖、人工审批 | `template design`、`approve`、`submit` |
| Spec Pack | `specs/SP-*/spec.md` | 完整结构、依赖合法、需求覆盖、整体人工审批 | `spec create`、`template spec`、`approve`、`submit` |
| Plan | `plan.md` | 每个 AC 有 Task 覆盖；每项有 Test、Implementation、Verification | `template plan`、`submit ... plan` |
| Code | 项目代码与测试 | 按 `next` 给出的 Provider、Skill 和策略完成 | `next` |
| Check | Spec/Delivery `check.md` | 测试、构建、静态检查、AC、审查与新鲜证据均通过 | `template check`、`submit ... check` |

### 命令参考

自然语言是推荐入口。已经安装宿主适配器时，也可以使用以下快捷命令：

| 动作 | Claude Code / CodeBuddy | Codex | 用途 |
|---|---|---|---|
| 创建 | `/sdd:new <id> "<标题>" <类型>` | `/sdd-new <id> "<标题>" <类型>` | 创建 Delivery。类型为 `APPLICATION_INIT` 或 `FEATURE_CHANGE`。 |
| 下一步 | `/sdd:next <id>` | `/sdd-next <id>` | 获取当前唯一允许的工作与阻塞项。 |
| 状态 | `/sdd:status <id>` | `/sdd-status <id>` | 查看 Workflow、Spec Packs、Current 与 Next。 |
| 审批 | `/sdd:approve <id> <artifact> "<审批人>"` | `/sdd-approve <id> <artifact> "<审批人>"` | 审批 `requirement`、`design` 或 `spec`。 |
| 诊断 | `/sdd:doctor` | `/sdd-doctor` | 检查项目、Agent 配置与 Git Hook。 |

没有 Agent、在脚本中或需要排障时使用 CLI：

```bash
npx sdd list
npx sdd new DLV-001 --title "会员中心 V1" --type APPLICATION_INIT
npx sdd status DLV-001
npx sdd next DLV-001
npx sdd inspect DLV-001
npx sdd events DLV-001
npx sdd template plan DLV-001 --spec SP-001
npx sdd template check DLV-001 --spec SP-001
npx sdd verify DLV-001
npx sdd doctor
```

### 审批、状态与事件

Requirement、Design、Spec 的审批均绑定当前产物的 SHA-256 hash。审批后修改文件会自动使审批失效，必须重新审批。`delivery.yaml` 和 `.sdd/events/*.jsonl` 是 Engine 管理的事实记录；不要手工修改它们。

### 执行选择与独立审查

Requirement、Design 保持原流程。进入执行前，开发者为每个 Delivery 明确选择一次：

| 选项 | 值 | 含义 |
|---|---|---|
| 方法 method | superpowers / native | 使用 Superpowers 方法，或直接按 Core 提供的原生计划、实现、检查指令执行 |
| 实现委派 delegation | inline / subagent / auto | 当前模型实现、要求子智能体实现，或按宿主能力选择；仅影响实现，不关闭独立审查 |

项目默认值位于 `.sdd/config.yaml`；新项目默认 `native / auto`，旧项目保持原配置。这些默认值用于推荐，不能替代开发者为 Delivery 作出选择。Delivery 的已记录选择优先于之后的项目配置，并在本次交付中保持固定；相同选择重复提交不重复记事件。

```bash
npx sdd config set execution.method native
npx sdd config set execution.delegation inline
npx sdd execution select DLV-001 --method native --delegation inline --by "开发者"
```

可以直接对 Agent 说“继续这个 Delivery”，也可以用已安装的 `/sdd-next` 或 `/sdd:next`。Agent 在 PLAN 前说明推荐、取得开发者选择，再通过 `npx sdd execution select` 或 MCP `sdd_select_execution` 保存。旧配置键 `execution.strategy` 仍作为 delegation 的兼容别名读取和设置；写回采用 method/delegation。

```yaml
version: 1
execution:
  method: superpowers
  delegation: inline
checks:
  test: [npm, test]
  typecheck: [npm, run, typecheck]
  build: [npm, run, build]
```

**独立审查是固定要求。** 一个 Spec 完成实现、自查和运行验证后，派发独立子智能体，集中审查需求符合性、代码质量和适用的兼容性。修复阻塞问题后复审；不因模块简单、原生方法或 inline 实现而省略。实现派发可以是 0，审查派发至少每 Spec 一次，两者分别说明。Delivery Check 汇总各 Spec 记录，重点验证本方集成、回归及交付验收。

Spec 模板在 Constraints 中提供固定独立审查条款，门禁要求保留该正文，并使用原有整组正文 hash 审批；修改条款或其他 Spec 内容后须重新批准。执行中的 PLAN/CHECK 也校验当前 Spec 批准。切勿把执行元数据当成已经批准的正文。

每个 Spec 的 check.md 除既有测试、构建、静态检查、AC、审查和新鲜验证证据，还必须包含：

```markdown
## Independent Review

Reviewer: independent-subagent <真实审查者标识>
Reviewed Version: <所审查的提交、工作树快照或其他可定位版本>
Scope: <本 Spec 的实现、需求和兼容性审查范围>
Dispatch: <真实宿主调用标识或可查询记录引用>
Result: PASS
Blocking Issues: 0
Re-review: <修复后的复审经过，或说明没有阻塞修复>
```

这些是记录格式示例，不是已执行证据。真实审查后再填写。代码更改后应审查对应新版本。Core 校验报告完整性并固定接受报告的 hash，不认证宿主实际派发、代码版本真实性或业务正确性；不得把自报文本当成强证明。宿主显式不支持子智能体时 Context/提交明确阻塞；未声明能力记为 unknown，不捏造能力或统计。无法得到调用次数时，次数记 unknown，但仍需真实的审查记录引用。

Core 不启动智能体，不提供强制 token/派发预算。总派发次数和最大并发应分别说明，复审也按真实过程记录。宿主未来提供统计时再据实接入。

足够小的需求允许只有一个 Spec；Spec/Plan 引用需求和设计，只写本包范围、AC、步骤、测试意图和验证，避免复制完整设计或预写整份实现。前后端可能由不同开发者负责：本方完成、契约兼容证据、对端真实联调分别记录；仅已批准 AC 明确包含的真实联调才阻塞本方完成，Mock 通过不得冒充真实联调。

历史 DONE 交付及其批准、事件不被重写。审计仍会核对必需的审批、事件和产物，以及最终 `check.md` 是否与提交时一致。无新审查标记的历史已完成 Spec 审查情况为未知；仍在 SPEC/执行中的未完成 Spec 必须补上正文审查条款、取得当前批准、记录执行选择并完成独立审查。删除或修改已接受的审查报告会被报告为过期。

独立 MCP 插件只从自身随附的构建或当前项目 Git 边界内的本地 npm 安装加载 Core；不从任意工作区 `dist/` 或 Git 根之外查找。项目本地依赖仍会执行代码，只在信任仓库及依赖时启用 MCP。若直接安装仓库提供的独立 Codex 插件，启动 Codex 前将 `SDD_PROJECT_DIR` 设为已安装 Core 的项目绝对路径（不要指向插件缓存目录）；使用 `init --agents codex --install --register-codex` 的项目级方式无需此变量。宿主写保护针对受支持的编辑工具，不能替代文件系统权限或沙箱。

Delivery Check 的正式结果写在对应章节，例如 `Integration: PASS`、`Regression: PASS`、`Delivery Level Acceptance: PASS`，证据说明另写。用 CLI 或 MCP 单独提交某一项证据时，该项也须以结果开头，例如 `PASS: 12 项集成测试通过` 或 `Integration: PASS (12 项通过)`；备注或代码示例中的 `PASS` 不算结果，任一来源的正式失败不能被另一来源覆盖。

### Logical Skills 与固定检查

默认 Requirement/Design/Spec Split 继续使用 Team SDD。Superpowers 方法使用 writing-plans、TDD；inline 实现将 subagent-driven-development 替换为 executing-plans。统一衔接规则要求按整个 Spec 集中审查，不启动逐微任务重复审查。native 方法直接提供原生指令，不依赖未安装的 native-* Skill。

`logical_skills` 仍只允许指定 Provider/Skill 组合内的子集，implementation 另允许 PRD 已定义的 executing-plans。移除某个 Superpowers 审查 Skill 不会移除固定的独立审查要求。

`checks` 支持受控的多语言预设白名单，禁止开放任意 Shell 命令：默认 `node`（`npm test`、`npm run typecheck`、`npm run build`），也支持通过 `npx sdd config set checks.preset <node|maven|gradle|go|python|dotnet>` 切换为 Maven、Gradle、Go、Python 或 .NET 固定检查预设；`doctor` 与 CI 会自动校验对应语言的项目清单。

### 团队诊断、Git Hook 与 CI

```bash
# 只读诊断；有问题时先按结果修复
npx sdd doctor

# 仅修复 Doctor 明确列出的安全本地项
npx sdd doctor --fix

# 正常 Delivery 校验、快速 Hook 校验、完整 CI 校验
npx sdd verify DLV-001
npx sdd verify --hook
npx sdd verify --ci
```

`repair` 仅补齐已有 Delivery 的派生目录：默认预览，`--apply` 才执行。找不到或无法读取 `delivery.yaml` 时会报错，不会创建空交付。

新 Spec 集审批使用固定的 ID 排序，不依赖系统语言。已有审批会尝试兼容旧的排序，不会自动改写；若旧区域排序仍无法匹配，需由人工核对后按流程处理，不能直接改 hash。

Git Hook 只运行快速流程完整性校验。安装器不会覆盖 Git 当前生效的自定义 Hook 或 Hook 路径（包括全局设置）。Git linked worktree 默认共享仓库配置；多个 worktree 使用 `.githooks` 时，Git 从各自工作目录读取 Hook 文件。CI 先审计仓库、审批、事件和 Gate，再运行固定三项检查（单项最多等待 10 分钟，失败时显示日志尾部）。Agent 适配或 MCP 配置有冲突时，先运行 `doctor` 和 `agents sync`；不要覆盖现有 `.mcp.json` 或用户自定义的同名命令。
