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

首次初始化会在安装依赖前检查项目根目录的清单。只匹配一种预设时自动使用，并在终端显示结果。找不到清单时沿用 `node` 默认值。匹配到多种预设时，会列出候选项，请用 `--checks-preset` 指定，示例如下。已有 `.sdd/config.yaml` 时，重复初始化会沿用其中的配置。

```bash
npx @zbp/sdd init --install --checks-preset maven
```

安装完成后，把终端末尾「开始使用 Team SDD」下的提示词粘贴到 Agent 聊天中，并附上需求或已有的 Delivery ID。提示词会让 Agent 读取 `.agents/skills/team-sdd/SKILL.md`、检查已有交付，并说明当前宿主能否派发独立审查子智能体。不自动识别 `.agents/skills/` 的宿主也可以按路径手动加载。更换 Agent 时使用同一个项目和 Delivery ID，无需重复建单或审批。

不使用 Agent 时也能在终端查看状态和下一步：

```bash
npx sdd next
```

默认推荐 `native`，不需要 Superpowers；仍须由开发者确认执行方式。独立审查门禁不变：当前宿主不支持独立审查时，可以先完成允许的步骤，再换到支持该能力的宿主继续同一交付。

### 可选：配置宿主原生命令与 MCP

首次安装也可直接选择以下宿主，结果会同时包含共享 Skill。已经通用安装的项目，改用 `npx sdd agents sync --agents <宿主>`。Codex 按需加 `--register-codex`。配置完成后，在对应宿主中重新打开项目，按下方方式检查入口。只配置 Codex 文件、当次未注册时，可先使用共享 Skill 启动交付。

### Claude Code

```bash
npx @zbp/sdd init --agents claude --install
```

重新打开项目后，运行 `/sdd:doctor` 检查命令是否可用。安装器还会将运行时写保护 `PreToolUse` Hook 无损合并到 `.claude/settings.json`，实时拦截直接编辑 `.sdd/` 与 `delivery.yaml`。

### CodeBuddy

```bash
npx @zbp/sdd init --agents codebuddy --install
```

重新打开项目后，运行 `/sdd:doctor` 检查命令是否可用。

### Codex

```bash
npx @zbp/sdd init --agents codex --install --register-codex
```

重新打开项目后，运行 `/sdd-doctor` 检查命令是否可用。Codex 使用连字符形式。

### Cursor

```bash
npx @zbp/sdd init --agents cursor --install
```

安装器会写入 `.cursor/rules/team-sdd.mdc` 并将 `team-sdd` 无损合并到 `.cursor/mcp.json`。重新打开项目后，可以在聊天中发送「请通过 Team SDD MCP 调用 `sdd_doctor` 检查当前项目」。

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

下面以改造已有会员列表为例。把示例需求换成你的业务描述或 PRD 路径，Team SDD 会为新交付分配编号。

> 请读取 `.agents/skills/team-sdd/SKILL.md`。为现有会员列表新增 CSV 导出，创建一个交付。只导出当前筛选条件下用户有权限查看的会员，包含姓名和状态两列。先写需求草案；有影响范围或验收的问题就先问我。告诉我 Delivery ID、当前阶段和需求文件的项目相对路径，先不要审批或提交推进。

Agent 会创建交付，并在需求阶段编写 `requirement.md`。如果导出范围、空结果行为或字段权限还不明确，先在聊天里回答，再看更新后的草案。假设这次分配到 `DLV-001`，回复里应能看到可复制的产物路径 `sdd/deliveries/DLV-001/requirement.md`。后续示例请使用实际编号。

### 2. 审批当前版本并推进

由有权限的需求负责人查看定稿后，在聊天中明确授权，例如：

> 我已核对 `DLV-001` 的当前需求版本，请以「你的实际姓名」批准需求并提交推进。

前置条件齐备时，Agent 会在同一轮记录审批、提交并汇报实际阶段。只想记录审批时，说「请以『你的实际姓名』批准 `DLV-001` 的当前需求版本」即可。

已有项目的功能变更还需要有权作决定的人明确**是否需要技术设计**并给出理由。如果这项决定尚未记录，Agent 会保留有效的需求审批，提示负责人补齐决定。若负责人确实判断不需要设计，可以这样说：

> 我确认 `DLV-001` 不需要单独做技术设计，因为只复用现有列表的筛选和权限规则，不改变接口契约或数据模型。请以「你的实际姓名」记录这个决定，并在确认需求审批仍有效后提交需求。

以上理由只是示例，按实际情况判断。新应用必须进行技术设计。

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
| 创建 | `/sdd:new [id] "<标题>" <类型>` | `/sdd-new [id] "<标题>" <类型>` | 创建 Delivery。类型为 `APPLICATION_INIT` 或 `FEATURE_CHANGE`。 |
| 下一步 | `/sdd:next [id]` | `/sdd-next [id]` | 获取当前允许的工作与阻塞项。 |
| 状态 | `/sdd:status [id]` | `/sdd-status [id]` | 查看 Workflow、Spec Packs、Current 与 Next。 |
| 审批 | `/sdd:approve <id> <artifact> ["<审批人>"] [--submit]` | `/sdd-approve <id> <artifact> ["<审批人>"] [--submit]` | 审批 `requirement`、`design` 或 `spec`。附上 `--submit` 时，前置条件齐备后同轮提交推进。 |
| 诊断 | `/sdd:doctor` | `/sdd-doctor` | 检查项目、Agent 配置与 Git Hook。 |

创建时省略 ID 会生成 `DLV-001` 形式的编号，按现有数字编号和事件记录递增。`status`、`next` 和 `agent context` 仅在恰有一个未完成 Delivery 时可以省略 ID。多个交付未完成时会提示候选 ID，可用 `sdd list` 查看详情。也可以始终显式指定 ID，包括查询已完成的交付。

### 人工审批确认

在对话中明确批准意图后，Agent 会请求宿主确认。核对确认框中的 Delivery、文件路径与 SHA-256 前 8 位，选择批准并提交。审批人默认取 `git config user.name`，可以在表单中修改。MCP 表单或终端预览之后，如果文件变更，Core 拒绝保存，请核对新版本后重新发起。整组 Spec 共用一个审批 hash。服务端最多等待表单回复 10 分钟。遇到 `APPROVAL_CONFIRMATION_TIMEOUT` 时，核对当前版本后重新发起审批。

在终端运行 `npx sdd approve <id> <requirement|design|spec>`，输入所展示 hash 的前 6 位完成确认。`npx sdd design decide <id> --required <true|false> --reason "<理由>"` 同样需要终端确认，也可在支持表单的宿主中完成。两个命令都可用 `--by "<姓名>"` 覆盖 Git 用户名。

| 记录的确认方式 | 强度 | 来源 |
|---|---|---|
| `elicitation` | strong | 在支持 MCP 表单的宿主中确认 |
| `cli-tty` | strong | 在交互终端中输入 hash 前缀 |
| `host-permission` | medium | 无表单时由符合项目规则的 Claude Code 发起工具权限询问，需显式提供审批人 |
| `cli-non-tty` | weak | 非交互 CLI 显式传入 `--yes` |

`host-permission` 仅适用于已识别的 Claude Code 会话项目，且项目必须配置两项审批工具的 `permissions.ask`。其他无表单宿主请使用交互终端。MCP 服务仍需信任宿主执行询问。此路径在工具许可通过后才计算审批 hash。请关闭审批工具的自动允许，可通过 `npx sdd doctor` 检查项目配置中已知的自动允许规则。非交互 CLI 的 `--yes` 表明调用方选择继续。若项目要求有表单或终端交互记录，可在 `.sdd/config.yaml` 中设置最低强度。

```yaml
approval:
  minimumConfirmation: strong
```

默认门槛为 `medium`。审批脚本需显式配置 `weak` 才能使用 `--yes`。新审批和 Design 决定在写入时校验门槛。`npx sdd verify --ci` 会检查仍可重新确认的条目。已完成的交付和已锁定的 Design 决定继续接受 hash 和事件一致性等审计。使用 `npx sdd inspect <id>` 或 UI 查看审批详情。

快捷命令可附上 `--submit`，在确认并通过前置检查后推进。使用终端时，先完成审批，再运行 `npx sdd submit`。

没有 Agent、在脚本中或需要排障时使用 CLI：

```bash
npx sdd list
npx sdd ui
npx sdd new --title "会员中心 V1" --type APPLICATION_INIT
npx sdd status
npx sdd next
npx sdd inspect DLV-001
npx sdd events DLV-001
npx sdd template plan DLV-001 --spec SP-001
npx sdd template check DLV-001 --spec SP-001
npx sdd verify DLV-001
npx sdd doctor
```

### 本地只读可视化（`sdd ui`）

想直观查看当前工作目录下的所有交付进度、画布流转与 `.md` 产物时，可在项目根目录启动本地只读实时界面：

```bash
# 默认监听 127.0.0.1:4173 并自动打开浏览器（端口被占用时自动选择空闲端口）
npx sdd ui

# 指定端口或禁用自动打开浏览器
npx sdd ui --port 4310 --no-open
```

主要能力：
- **Delivery 看板**：按「未开始 / 进行中 / 已完成」三列展示当前工作目录的交付，支持按编号或名称搜索；点击卡片从右侧滑出详情抽屉查看全阶段进度，点击底部「进入交付画布」下钻。
- **交付流程画布**：在一个 Delivery 内以 6 列空间画布展示「需求基线 → 设计方案 → Spec 包 → Plan 与编码 → Plan 检查 → Delivery 检查」的流转关系与橙色待处理阻塞项，支持平滑缩放、拖拽与「聚焦阻塞」高亮；点击任意节点在抽屉查看更新与审批信息、关联需求、检查项与任务明细。
- **Markdown 文档预览与事件审计**：内置「文档预览」支持按文件树浏览全部 `.md` 产物（渲染预览 / 原文切换与右侧大纲目录），并在「事件审计」中查看 `.sdd/events/<DLV-xxx>.jsonl` 的只追加时间线。
- **只读、实时与离线安全**：服务默认监听 `127.0.0.1`，局域网访问时，用 `--host <本机局域网 IP>` 绑定并通过同一个 IP 打开页面。通配监听地址 `0.0.0.0` 和 `::` 不会把网卡 IP 加入 Host 白名单。只读接口校验 Host 和 Origin，拒绝跨站请求。Markdown 预览限 2 MiB，页面脚本使用逐响应生成的 CSP nonce。界面通过 SSE 监听 `.sdd/` 与 `sdd/deliveries/` 变更自动刷新。即使漏掉文件变更通知，手动刷新页面时的快照缓存也最多保留 5 秒。前端资源完全内嵌、无外网 CDN 依赖，内网离线环境可直接使用。

SPEC 阶段可使用 `npx sdd spec update <Delivery ID> <Spec ID> --title <标题>` 修改标题。修改 `spec.md` 的 AC 后，用 `--acceptance-criterion <AC IDs...>` 同步元数据。用 `--depends-on <Spec IDs...>` 更新依赖，用 `--clear-dependencies` 清空依赖。使用 `npx sdd spec remove <Delivery ID> <Spec ID>` 将没有被其他 Pack 依赖的 Spec 移到 `specs/.removed/`。修改文件或移除 Pack 后需重新批准整组 Spec，再运行 `npx sdd submit <Delivery ID> spec`。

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

`checks` 只接受白名单中的固定命令。首次初始化支持自动探测或 `--checks-preset`，已有配置可通过 `npx sdd config set checks.preset <node|maven|gradle|go|python|dotnet>` 修改。`doctor` 检查项目清单和 Gradle Wrapper 等前置条件，CI 按已配置的预设执行固定检查。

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
# 例如在 release 分支要求所有 Delivery 完成
npx sdd verify --ci --strict-active
```

`repair <id>` 默认预览，`--apply` 才写入。它可以补齐派生目录、将本机进程已经退出且超过 60 秒的锁移出活动位置，清除超过 60 秒的旧版空锁和遗留锁暂存目录，以及在事件和产物 hash 能验证时补齐最后一次中断操作的元数据。其他历史不一致需要人工检查。

新 Spec 集审批使用固定的 ID 排序，不依赖系统语言。已有审批会尝试兼容旧的排序，不会自动改写；若旧区域排序仍无法匹配，需由人工核对后按流程处理，不能直接改 hash。

Git Hook 只运行快速流程完整性校验。安装器不会覆盖 Git 当前生效的自定义 Hook 或 Hook 路径（包括全局设置）。Git linked worktree 默认共享仓库配置；多个 worktree 使用 `.githooks` 时，Git 从各自工作目录读取 Hook 文件。CI 校验已记录的元数据、事件、审批 hash 和已完成的检查报告。配置有效时，CI 也会运行项目的 test、typecheck、build，即使审计发现阻塞（单项最多等待 10 分钟，失败时显示日志尾部）。进行中的 Gate 默认只提供信息。使用 `--strict-active` 可要求所有 Delivery 完成。Agent 适配或 MCP 配置有冲突时，先运行 `doctor` 和 `agents sync`；不要覆盖现有 `.mcp.json` 或用户自定义的同名命令。
