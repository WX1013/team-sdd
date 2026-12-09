# Team SDD Core

`@zbp/sdd` 是面向团队的受治理研发工作流。Agent 负责编写需求、设计、Spec、计划、代码和检查报告；Core 负责校验 Gate、记录人工审批、推进状态并保存事件审计。它适用于 Node、Java、Go、Python、.NET 等工程。

本页面向业务项目使用者。维护、测试和 Nexus 发布请阅读 [MAINTAINERS.md](./MAINTAINERS.md)。

**目录**

1. [首次安装](#1-首次安装)：5 分钟内在项目里装好 Team SDD。
2. [完成第一个 Delivery](#2-完成第一个-delivery)：用自然语言走完第一次交付。
3. [Team SDD 工作流、治理与自定义](#3-team-sdd-工作流治理与自定义)：阶段、Gate、审批、执行方式、独立审查和项目配置。
4. [命令与 MCP 参考](#4-命令与-mcp-参考)：快捷命令、CLI 全部命令和 MCP 工具。
5. [诊断、Git Hook 与 CI](#5-诊断git-hook-与-ci)：排障、修复和团队流水线。

## 1. 首次安装

### 前置条件

- Node.js 22.12 或更高版本。
- 能访问团队 Nexus 的 `npm-group` 仓库。如果需要认证，请使用团队提供的凭据。
- 推荐在 Git 仓库中使用。Team SDD 会安装 Git Hook；不在 Git 仓库中时跳过这一步，其他功能不受影响。

### 通用安装（推荐）

在目标项目根目录复制运行下面这段命令，不必先选 Agent。第一行让 npm 把 `@zbp` 的 Registry 写入用户配置，只需运行一次。第二行初始化当前项目。

```bash
npm config set @zbp:registry=https://nexus.zyzbp.cn/repository/npm-group/ --location=user &&
  npx @zbp/sdd init --install
```

如果项目的 `.npmrc` 或你的用户配置已经为 `@zbp` 指定了团队 Registry，直接运行安装命令即可。

```bash
npx @zbp/sdd init --install
```

团队可以把下面这行提交到业务项目的 `.npmrc`。成员克隆项目后即可直接运行安装命令，认证凭据继续由用户配置或 CI Secret 提供。

```ini
@zbp:registry=https://nexus.zyzbp.cn/repository/npm-group/
```

这条命令会完成以下工作：

- 创建 `.sdd/config.yaml`，并根据项目根目录的清单自动选择检查预设（例如找到 `pom.xml` 时使用 `maven`）。
- 把 `@zbp/sdd` 安装为项目开发依赖。没有 `package.json` 时，会自动创建一个最小的私有清单。
- 把共享 Skill 放到 `.agents/skills/`，入口是 `.agents/skills/team-sdd/SKILL.md`。默认包含需求、设计、Spec 拆分，以及正元一站式和消息引擎接入资料。
- 在 Git 仓库中安装 `.githooks/pre-commit`。

匹配到多种检查预设时，命令会列出候选项，请用 `--checks-preset` 指定：

```bash
npx @zbp/sdd init --install --checks-preset maven
```

不需要正元平台接入 Skill 时，加 `--skills core`；只要其中一个时，传 `--skills zbp-aio-integration` 或 `--skills zbp-message-integration`。已有 `.sdd/config.yaml` 时，重复初始化会沿用其中的配置。

通用安装不会配置 MCP 或宿主插件。只要 Agent 能读写项目文件并运行终端命令，就可以通过共享 Skill 和本地 CLI 工作。

### 验证安装

```bash
npx sdd doctor
```

没有问题时显示 `Doctor found no issues.`。有问题时，按每条结果给出的下一步处理。

### 可选：配置宿主原生命令与 MCP

想用斜杠快捷命令、MCP 工具和审批确认框时，按使用的宿主选装。首次安装可以直接带上 `--agents`，结果同时包含共享 Skill。已经通用安装的项目，改用 `npx sdd agents sync --agents <宿主>`。配置完成后，在对应宿主中重新打开项目。

| 宿主 | 安装命令 | 写入内容 | 检查方式 |
|---|---|---|---|
| Claude Code | `npx @zbp/sdd init --agents claude --install` | `.claude/commands/sdd/`、`.mcp.json`、`.claude/settings.json`（写保护 Hook、审批工具询问规则） | 运行 `/sdd:doctor` |
| CodeBuddy | `npx @zbp/sdd init --agents codebuddy --install` | `.codebuddy/commands/sdd/`、`.codebuddy/skills/`、`.mcp.json`、`.codebuddy/settings.json`（审批工具询问规则） | 运行 `/sdd:doctor` |
| Codex | `npx @zbp/sdd init --agents codex --install --register-codex` | `.agents/plugins/team-sdd/`（插件、Skill、MCP 配置）、`.agents/plugins/marketplace.json` | 运行 `/sdd-doctor` |
| Cursor | `npx @zbp/sdd init --agents cursor --install` | `.cursor/rules/team-sdd.mdc`、`.cursor/mcp.json` | 在聊天中说「请通过 Team SDD MCP 调用 `sdd_doctor` 检查当前项目」 |

补充说明：

- 可以一次选多个宿主，例如 `--agents claude,codex`，或用 `--agents all`。
- 安装器把 `team-sdd` 无损合并进已有的 `.mcp.json`、`.cursor/mcp.json` 和 settings 文件，不覆盖你的其他配置。
- Claude Code 的写保护 Hook 会实时拦截 Agent 直接编辑 `.sdd/`、`delivery.yaml` 和工作流锁文件。
- Codex 的 `--register-codex` 会把项目插件注册到本地 Codex。只写文件、当次未注册时，可先用共享 Skill 启动交付。

### 更新 Team SDD

在项目根目录更新包，再同步共享 Skill：

```bash
npm install -D @zbp/sdd@latest
```

```bash
npx sdd agents sync
```

已装原生入口的项目，给同步命令加 `--agents claude`、`--agents codebuddy`、`--agents codex`、`--agents cursor` 或 `--agents all`，同步后重新打开对应 Agent。同步不会重置已有的项目配置、交付和审批。

- 卸载单个宿主适配器：`npx sdd agents remove --agents <宿主>`。
- 切换到 `--skills core` 后，清理旧的受管领域 Skill 文件：`npx sdd agents prune`。遇到你修改过的文件会拒绝删除。

如果项目曾手动安装 `zbp-aio-integration` 或 `zbp-message-integration`，同步前先备份自定义内容，并与新版包内的 Skill 及引用文件比对。决定采用官方版本后，把同路径文件对齐到包内版本，再执行同步。安装器会登记内容一致的文件；遇到内容不同的未管理文件会停止同步，并提示 `Refusing to overwrite user-modified Agent file`。

## 2. 完成第一个 Delivery

在你常用的 Agent 中打开**已安装 Team SDD 的项目根目录**，然后在聊天框里直接说你要做什么。**首次使用不用记斜杠命令，也不需要配置 MCP。** 如果宿主没有自动发现 Skill，在消息里明确让它读取 `.agents/skills/team-sdd/SKILL.md`。

`init` 结束时，终端末尾「开始使用 Team SDD」下面会给出一句可直接粘贴的提示词，也可以用下面的示例。

### 1. 用自然语言创建交付

下面以改造已有会员列表为例。把示例需求换成你的业务描述或 PRD 路径，Team SDD 会为新交付分配编号。

> 请读取 `.agents/skills/team-sdd/SKILL.md`。为现有会员列表新增 CSV 导出，创建一个交付。只导出当前筛选条件下用户有权限查看的会员，包含姓名和状态两列。先写需求草案；有影响范围或验收的问题就先问我。告诉我 Delivery ID、当前阶段和需求文件的项目相对路径，先不要审批或提交推进。

Agent 会创建交付，并在需求阶段编写 `requirement.md`。如果导出范围、空结果行为或字段权限还不明确，先在聊天里回答，再看更新后的草案。假设这次分配到 `DLV-001`，回复里应能看到可复制的产物路径 `sdd/deliveries/DLV-001/requirement.md`。后续示例请使用实际编号。

### 2. 审批当前版本并推进

由有权限的需求负责人查看定稿后，在聊天中明确授权，例如：

> 我已核对 `DLV-001` 的当前需求版本，请批准需求并提交推进。

Agent 会请求宿主弹出确认框。核对框中的 Delivery、文件路径和 SHA-256 前 8 位，确认审批人姓名后选择批准。前置条件齐备时，Agent 会在同一轮记录审批、提交并汇报实际阶段。只想记录审批时，说「请批准 `DLV-001` 的当前需求版本」即可。

宿主不支持确认框时，Agent 会请你本人在终端运行审批命令：

```bash
npx sdd approve DLV-001 requirement
```

终端会显示文件和 hash，输入 hash 的前 6 位即完成确认。详见[人工审批确认](#人工审批确认)。

已有项目的功能变更还需要有权作决定的人明确**是否需要技术设计**并给出理由。如果这项决定尚未记录，Agent 会保留有效的需求审批，提示负责人补齐决定。若负责人确实判断不需要设计，可以这样说：

> 我确认 `DLV-001` 不需要单独做技术设计，因为只复用现有列表的筛选和权限规则，不改变接口契约或数据模型。请记录这个决定，并在确认需求审批仍有效后提交需求。

以上理由只是示例，按实际情况判断。新应用必须进行技术设计。

### 3. 继续同一个 Delivery

可以在同一会话继续，也可以让另一个 Agent 打开同一个项目后说：

> 请继续已有交付 `DLV-001`。先查看当前阶段、已有审批和阻塞项；不要重新建单，也不要重复请求仍有效的审批。执行当前允许的下一步，并告诉我做了什么、产物路径和接下来需要谁处理什么。

后续按门禁依次完成设计（如适用）、Spec 拆分、计划、实现和检查，直到状态到达 `DONE`。途中会遇到这几处需要人参与：

- **审批：** Requirement、Design、Spec 拆分各一次。
- **执行方式：** 进入执行前，开发者为本次交付选择一次方法和实现委派方式。
- **独立审查：** 每个 Spec 完成实现后，由独立子智能体审查。

按 Agent 给出的说明处理，不跳过门禁。只想看进度时，可以说“只查看 `DLV-001` 的状态，不修改任何文件”。不用 Agent 时，在终端运行：

```bash
npx sdd status DLV-001
```

```bash
npx sdd next DLV-001
```

想直观查看全部交付，运行 `npx sdd ui` 打开本地只读界面，见[本地只读可视化](#本地只读可视化sdd-ui)。需要固定命令、写脚本或排障时，再看[命令参考](#命令参考)。

## 3. Team SDD 工作流、治理与自定义

### 工作流总览

```text
Requirement → Technical Design（按类型/人工决定） → Spec Pack → Plan → Code → Check → Done
```

分工如下：

- **Agent** 分析需求、编写产物、实现代码、运行测试。
- **Core（Engine）** 校验 Gate、保存事件、推进状态。Agent 不能自行修改状态。
- **人** 在三处 Human Gate 审批：Requirement、Technical Design、Spec 拆分。

Delivery 有两种类型：

| 类型 | 用途 | Technical Design |
|---|---|---|
| `APPLICATION_INIT` | 新应用 | 必须经过 |
| `FEATURE_CHANGE` | 已有项目的功能变更 | 由人记录 Design Decision；只有明确决定“不需要”时才跳过 |

Delivery 状态依次为 `REQUIREMENT → DESIGN → SPEC → EXECUTION → CHECK → DONE`。进入 `EXECUTION` 后，每个 Spec Pack 独立经过 `READY → PLAN → CODE → CHECK → DONE`；全部 Spec 完成后，Delivery 进入 `CHECK` 做交付级验证。

### 各阶段产物与 Gate

| 环节 | 主要产物 | 通过条件 | 常用动作 |
|---|---|---|---|
| Requirement | `requirement.md` | Source、Scope、Baseline 齐全，无阻塞问题，有当前版本的人工审批；`FEATURE_CHANGE` 还需 Design Decision | `template requirement`、`approve`、`submit` |
| Technical Design | `design.md` | 16 个必填设计章节、覆盖全部需求编号、人工审批 | `template design`、`approve`、`submit` |
| Spec Pack | `specs/SP-*/spec.md` | 结构完整、依赖合法无环、覆盖全部需求、AC 与元数据一致、整组人工审批 | `spec create/update/remove`、`template spec`、`approve`、`submit` |
| Plan | `specs/SP-*/plan.md` | 每个 AC 有 Task 覆盖；每个 Task 有 Test、Implementation、Verification；依赖的 Spec 已完成 | `template plan`、`submit ... plan` |
| Code | 项目代码与测试 | 按 `next` 给出的方法和委派方式完成 | `next` |
| Spec Check | `specs/SP-*/check.md` | 测试、构建、静态检查、每个 AC 均为 PASS；独立审查通过；有新鲜验证证据 | `template check --spec`、`submit ... check --spec` |
| Delivery Check | `check.md` | 全部 Spec 完成、需求覆盖 100%、集成、回归和交付验收均为 PASS | `template check`、`submit ... check` |

所有产物都在 `sdd/deliveries/<Delivery ID>/` 下。`delivery.yaml` 和 `.sdd/events/*.jsonl` 由 Core 管理，不要手工修改。

### 人工审批确认

Requirement、Design、Spec 的审批都绑定产物当前内容的 SHA-256 hash。审批后修改文件，审批自动失效，必须重新审批。整组 Spec 共用一个审批 hash。

**在对话中审批：** 表达批准意图后，Agent 调用 MCP `sdd_approve`，宿主弹出确认框。核对框中的 Delivery、文件路径与 SHA-256 前 8 位，选择批准并提交。

- 审批人默认取 `git config user.name`，可以在表单中修改。
- 确认框弹出之后文件如果被修改，Core 会拒绝保存，请核对新版本后重新发起。
- 服务端最多等待表单回复 10 分钟。遇到 `APPROVAL_CONFIRMATION_TIMEOUT` 时，核对当前版本后重新发起审批。

**在终端审批：** 运行 `npx sdd approve <id> <requirement|design|spec>`，输入所展示 hash 的前 6 位完成确认。`npx sdd design decide <id> --required <true|false> --reason "<理由>"` 同样需要终端确认，也可在支持表单的宿主中完成。两个命令都可用 `--by "<姓名>"` 覆盖 Git 用户名。

每条审批都会记录确认方式：

| 记录的确认方式 | 强度 | 来源 |
|---|---|---|
| `elicitation` | strong | 在支持 MCP 表单的宿主中确认 |
| `cli-tty` | strong | 在交互终端中输入 hash 前缀 |
| `host-permission` | medium | 无表单时由符合项目规则的 Claude Code 发起工具权限询问，需显式提供审批人 |
| `cli-non-tty` | weak | 非交互 CLI 显式传入 `--yes` |

`host-permission` 仅适用于已识别的 Claude Code 会话，且项目必须为两项审批工具配置 `permissions.ask`（安装器会自动写入）。其他不支持表单的宿主请使用交互终端。请不要为审批工具开启自动允许，`npx sdd doctor` 会检查项目配置中已知的自动允许规则。

项目可在 `.sdd/config.yaml` 中设置最低确认强度：

```yaml
approval:
  minimumConfirmation: strong
```

默认门槛为 `medium`，所以默认配置下 `--yes` 会被拒绝；审批脚本需显式配置 `weak` 才能使用 `--yes`。新审批和 Design 决定在写入时校验门槛。`npx sdd verify --ci` 会检查仍可重新确认的条目；已完成的交付和已锁定的 Design 决定不参与强度检查，但继续接受 hash 和事件一致性审计。

审批不等于提交。快捷命令可附上 `--submit`，在确认并通过前置检查后推进；使用终端时，先完成审批，再运行 `npx sdd submit`。用 `npx sdd inspect <id>` 或 UI 查看审批是否有效、由谁确认、确认方式。

### Spec Pack 管理

Spec 只能在 Delivery 处于 `SPEC` 状态时创建、修改和删除：

```bash
npx sdd spec create DLV-001 SP-001 --title "导出接口" --acceptance-criterion AC-001 AC-002
npx sdd spec create DLV-001 SP-002 --title "导出按钮" --depends-on SP-001
```

- 修改标题：`npx sdd spec update <Delivery ID> <Spec ID> --title <标题>`。
- 修改 `spec.md` 的 AC 后，用 `--acceptance-criterion <AC IDs...>` 同步元数据。传入的 AC 必须与正文一致。
- 用 `--depends-on <Spec IDs...>` 更新依赖，用 `--clear-dependencies` 清空依赖。正文的 Dependencies 章节会同步更新。
- `npx sdd spec remove <Delivery ID> <Spec ID>` 把没有被其他 Pack 依赖的 Spec 移到 `specs/.removed/`，不直接删除文件。

修改文件或移除 Pack 后需重新批准整组 Spec，再运行 `npx sdd submit <Delivery ID> spec`。足够小的需求允许只有一个 Spec。Spec 和 Plan 引用需求与设计，只写本包的范围、AC、步骤、测试意图和验证，避免复制完整设计或预写整份实现。

### 执行选择

进入执行前，开发者为每个 Delivery 明确选择一次：

| 选项 | 值 | 含义 |
|---|---|---|
| 方法 method | `native` / `superpowers` | 直接按 Core 提供的原生计划、实现、检查指令执行，或使用 Superpowers 方法 |
| 实现委派 delegation | `auto` / `inline` / `subagent` | 按宿主能力选择、当前模型实现、要求子智能体实现；只影响实现，不关闭独立审查 |

新项目默认 `native / auto`，不需要安装 Superpowers。项目默认值只用于推荐，不能替代开发者的选择。Delivery 记录的选择在本次交付中保持固定，优先于之后修改的项目配置。

通常直接对 Agent 说“继续这个 Delivery”即可。Agent 在 PLAN 前说明推荐，取得开发者选择后，通过 `npx sdd execution select` 或 MCP `sdd_select_execution` 保存。也可以自己运行：

```bash
npx sdd config set execution.method native
npx sdd config set execution.delegation inline
npx sdd execution select DLV-001 --method native --delegation inline --by "开发者"
```

旧配置键 `execution.strategy` 仍作为 delegation 的兼容别名读取和设置，写回时采用 method/delegation。

### 独立审查

**独立审查是固定要求。** 每个 Spec 完成实现、自查和运行验证后，派发独立子智能体，集中审查需求符合性、代码质量和适用的兼容性。修复阻塞问题后复审。不因模块简单、使用原生方法或 inline 实现而省略。实现派发次数可以是 0，审查派发至少每个 Spec 一次，两者分别说明。

Spec 模板在 Constraints 中提供固定的独立审查条款，Gate 要求保留该正文。每个 Spec 的 `check.md` 除测试、构建、静态检查、AC、代码审查和新鲜验证证据外，还必须包含：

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

这是记录格式示例，不是已执行的证据。真实审查后再填写；代码更改后应审查对应的新版本。

Core 校验报告的完整性，并固定所接受报告的 hash，但不认证宿主实际派发了审查、代码版本是否真实或业务是否正确，不能把自报文本当成强证明。宿主显式不支持子智能体时，Context 和提交会明确阻塞；未声明能力时记为 unknown。当前宿主不支持独立审查时，可以先完成允许的步骤，再换到支持该能力的宿主继续同一个 Delivery。

### 检查证据格式

用 CLI 或 MCP 提交 Spec Check 时，每条证据都写成「命令: PASS」：

```bash
npx sdd submit DLV-001 check --spec SP-001 --tests "npm test: PASS" --build "npm run build: PASS" --static-check "npm run typecheck: PASS"
```

Delivery Check 的正式结果写在 `check.md` 对应章节，例如 `Integration: PASS`、`Regression: PASS`、`Delivery Level Acceptance: PASS`，证据说明另写。单独提交某一项证据时，也须以结果开头，例如 `PASS: 12 项集成测试通过` 或 `Integration: PASS (12 项通过)`。备注或代码示例中的 `PASS` 不算结果，任一来源的正式失败不能被另一来源覆盖。

前后端可能由不同开发者负责：本方完成、契约兼容证据、对端真实联调分别记录。只有已批准 AC 明确包含的真实联调才阻塞本方完成，Mock 通过不得冒充真实联调。

### 项目配置

项目配置在 `.sdd/config.yaml`：

```yaml
version: 1
execution:
  method: native
  delegation: auto
checks:
  test: [npm, test]
  typecheck: [npm, run, typecheck]
  build: [npm, run, build]
# 可选
approval:
  minimumConfirmation: medium
```

- `checks` 只接受白名单中的固定命令。已有配置可以用 `npx sdd config set checks.preset <node|maven|gradle|go|python|dotnet>` 切换预设。`doctor` 会检查项目清单和 Gradle Wrapper 等前置条件，CI 按已配置的预设执行固定检查。
- `logical_skills` 可以为各阶段指定 Provider 和 Skill，但只允许在规定的组合内选择。默认 Requirement、Design、Spec Split 使用 Team SDD 自带的 Skill；Superpowers 方法使用 writing-plans 和 TDD，inline 实现用 executing-plans 替代 subagent-driven-development。移除某个 Superpowers 审查 Skill 不会取消固定的独立审查要求。
- 用 `npx sdd config show` 查看当前生效的配置。

### 历史交付与兼容

- 已完成（DONE）的交付及其审批、事件不会被重写。审计仍会核对必需的审批、事件和产物，以及最终 `check.md` 是否与提交时一致。
- 没有新审查标记的历史已完成 Spec，审查情况记为未知。仍在 SPEC 或执行中的 Spec 必须补上审查条款、取得当前批准、记录执行选择并完成独立审查。
- 新 Spec 集审批使用固定的 ID 排序，不依赖系统语言。已有审批会尝试兼容旧的排序，不会自动改写；仍无法匹配时，需人工核对后按流程处理，不能直接改 hash。

## 4. 命令与 MCP 参考

### 命令参考

自然语言是推荐入口。已经安装宿主适配器时，也可以使用以下快捷命令：

| 动作 | Claude Code / CodeBuddy | Codex | 用途 |
|---|---|---|---|
| 创建 | `/sdd:new [id] "<标题>" <类型>` | `/sdd-new [id] "<标题>" <类型>` | 创建 Delivery。类型为 `APPLICATION_INIT` 或 `FEATURE_CHANGE`。 |
| 下一步 | `/sdd:next [id]` | `/sdd-next [id]` | 获取当前允许的工作与阻塞项。 |
| 状态 | `/sdd:status [id]` | `/sdd-status [id]` | 查看 Workflow、Spec Packs、Current 与 Next。 |
| 审批 | `/sdd:approve <id> <artifact> ["<审批人>"] [--submit]` | `/sdd-approve <id> <artifact> ["<审批人>"] [--submit]` | 审批 `requirement`、`design` 或 `spec`，审批人只作为确认框的默认值。附上 `--submit` 时，前置条件齐备后同轮提交推进。 |
| 诊断 | `/sdd:doctor` | `/sdd-doctor` | 检查项目、Agent 配置与 Git Hook。 |

没有 Agent、在脚本中或需要排障时使用 CLI。常用命令如下：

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

创建时省略 ID 会生成 `DLV-001` 形式的编号，按现有编号和事件记录递增。`status`、`next` 和 `agent context` 仅在恰有一个未完成 Delivery 时可以省略 ID；多个交付未完成时会提示候选 ID。也可以始终显式指定 ID，包括查询已完成的交付。大部分查询命令支持 `--json`，便于脚本读取。

### CLI 完整命令

**安装与 Agent 适配**

| 命令 | 说明 |
|---|---|
| `sdd init [--install] [--agents <宿主>] [--skills <选择>] [--checks-preset <预设>] [--register-codex]` | 初始化项目。`--agents` 取 `all`、`claude`、`codex`、`codebuddy`、`cursor`，可逗号分隔；`--skills` 取 `all`、`core`、`none`、`zbp-aio-integration`、`zbp-message-integration` |
| `sdd agents sync [--agents <宿主>] [--skills <选择>] [--register-codex]` | 刷新共享 Skill，并按需刷新宿主适配器 |
| `sdd agents remove --agents <宿主>` | 卸载指定宿主的受管文件 |
| `sdd agents prune` | 清理不再选择的受管领域 Skill，不删除你修改过的文件 |

**交付与查询**

| 命令 | 说明 |
|---|---|
| `sdd new [id] --title <标题> --type <APPLICATION_INIT\|FEATURE_CHANGE>` | 创建 Delivery |
| `sdd list [--json]` | 列出所有 Delivery 及其状态 |
| `sdd status [id] [--json]` | 查看 Delivery 状态 |
| `sdd next [id] [--subagents\|--no-subagents]` | 查看下一步、使用的 Skill 和阻塞项 |
| `sdd inspect <id> [--json]` | 查看元数据、当前 Spec、审批有效性和确认方式 |
| `sdd events <id> [--json]` | 查看事件日志 |
| `sdd agent context [id] [--json] [能力参数]` | 输出给 Agent 的完整上下文。能力参数包括 `--subagents`、`--mcp`、`--no-shell` 等 |
| `sdd ui [--port <端口>] [--host <地址>] [--no-open]` | 启动本地只读可视化界面 |

**产物与推进**

| 命令 | 说明 |
|---|---|
| `sdd template <requirement\|design> <id>` | 输出需求或设计模板 |
| `sdd template <spec\|plan> <id> --spec <Spec ID>` | 输出 Spec 或 Plan 模板 |
| `sdd template check <id> [--spec <Spec ID>]` | 输出 Spec Check 或 Delivery Check 模板 |
| `sdd spec create <id> <Spec ID> --title <标题> [--depends-on <IDs...>] [--acceptance-criterion <AC...>]` | 创建 Spec Pack |
| `sdd spec update <id> <Spec ID> [--title] [--depends-on <IDs...>\|--clear-dependencies] [--acceptance-criterion <AC...>]` | 修改 Spec Pack |
| `sdd spec remove <id> <Spec ID>` | 把 Spec Pack 归档到 `specs/.removed/` |
| `sdd submit <id> <requirement\|design\|spec\|plan\|check> [--spec <Spec ID>] [证据参数]` | 提交产物并经 Gate 推进。Plan 和 Spec Check 需要 `--spec`。Spec Check 证据用 `--tests`、`--build`、`--static-check`；Delivery Check 证据用 `--integration`、`--regression`、`--delivery-acceptance` |

**审批与决定**

| 命令 | 说明 |
|---|---|
| `sdd approve <id> <requirement\|design\|spec> [--by <姓名>] [--yes]` | 记录人工审批。交互终端中输入 hash 前缀确认 |
| `sdd design assess <id> --reason <理由> [--impact <影响...>] [--json]` | 评估功能变更是否建议做技术设计，不改变状态 |
| `sdd design decide <id> --required <true\|false> --reason <理由> [--by <姓名>] [--yes]` | 记录人工 Design 决定 |
| `sdd execution select <id> --method <native\|superpowers> --delegation <auto\|inline\|subagent> --by <姓名> [--reason <理由>]` | 记录本次交付的执行选择 |

`design assess` 的影响项可取 `architecture_change`、`database_schema_change`、`public_api_change`、`external_integration_change`、`security_change`、`permission_change`、`deployment_change`、`cross_module_change`、`data_migration`。

**配置、校验与修复**

| 命令 | 说明 |
|---|---|
| `sdd config show [--json]` | 查看项目配置 |
| `sdd config set <键> <值>` | 可设置 `execution.method`、`execution.delegation`、`checks.preset` |
| `sdd verify <id> [--json]` | 校验单个 Delivery 的当前 Gate 和审计 |
| `sdd verify --hook` / `sdd verify --ci [--strict-active]` | 仓库级快速校验或完整 CI 校验 |
| `sdd doctor [--fix] [--json]` | 诊断环境、Agent 配置和 Git Hook；`--fix` 只修复明确列出的安全项 |
| `sdd repair <id> [--dry-run\|--apply] [--json]` | 预览或执行修复，见[修复中断的操作](#修复中断的操作) |

### MCP 工具

配置了宿主适配器后，Agent 通过名为 `team-sdd` 的 MCP Server 调用 Core。所有工具都需要传入项目根目录的绝对路径 `root`，返回 JSON。

| 工具 | 类型 | 用途 |
|---|---|---|
| `sdd_get_context` | 只读 | 获取当前阶段的完整 Agent 指令、产物路径和阻塞项，通常是第一个调用 |
| `sdd_list` | 只读 | 列出所有 Delivery |
| `sdd_status` | 只读 | 查看 Delivery 状态 |
| `sdd_next` | 只读 | 查看下一步活动和阻塞项 |
| `sdd_inspect` | 只读 | 查看元数据、审批有效性（`approvalsCurrent`）和下一步 |
| `sdd_verify` | 只读 | 评估当前 Gate |
| `sdd_doctor` | 只读 | 诊断项目、Agent 适配和 Git Hook，不做修复 |
| `sdd_template` | 只读 | 生成 requirement、design、spec、plan、check 模板 |
| `sdd_assess_design` | 只读 | 评估功能变更是否建议做技术设计 |
| `sdd_new` | 写入 | 创建 Delivery |
| `sdd_spec_create` / `sdd_spec_update` / `sdd_spec_remove` | 写入 | 在 SPEC 阶段创建、修改、归档 Spec Pack |
| `sdd_submit_artifact` | 写入 | 提交产物和证据，经 Gate 推进 |
| `sdd_select_execution` | 写入 | 记录开发者选择的执行方式 |
| `sdd_approve` | 人工确认 | 记录审批。宿主支持表单时弹出确认框，由人确认 |
| `sdd_decide_design` | 人工确认 | 记录 Design 决定。宿主支持表单时由人确认或修改决定 |

`sdd_approve` 和 `sdd_decide_design` 只应在用户表达意图后调用，安装器会把它们配置为每次调用都询问用户（Claude Code、CodeBuddy 的 `permissions.ask`，Codex 的 `approval_mode: prompt`）。

MCP 相关说明：

- 项目级 MCP 配置启动的是 `node_modules/@zbp/sdd/dist/mcp-server.js`，所以需要先完成 `init --install`。
- 独立 MCP 插件只从自身随附的构建或当前项目 Git 边界内的本地 npm 安装加载 Core，不从任意工作区 `dist/` 或 Git 根之外查找。项目本地依赖仍会执行代码，只在信任仓库及依赖时启用 MCP。
- 直接安装仓库提供的独立 Codex 插件时，启动 Codex 前把 `SDD_PROJECT_DIR` 设为已安装 Core 的项目绝对路径，不要指向插件缓存目录。使用 `init --agents codex --install --register-codex` 的项目级方式无需此变量。
- 宿主写保护只针对受支持的编辑工具，不能替代文件系统权限或沙箱。

### 本地只读可视化（`sdd ui`）

想直观查看当前工作目录下的所有交付进度、画布流转与 `.md` 产物时，可在项目根目录启动本地只读实时界面：

```bash
# 默认监听 127.0.0.1:4173 并自动打开浏览器（端口被占用时自动选择空闲端口）
npx sdd ui

# 指定端口或禁用自动打开浏览器
npx sdd ui --port 4310 --no-open
```

主要能力：

- **Delivery 看板**：按「未开始 / 进行中 / 已完成」三列展示交付，支持按编号或名称搜索；点击卡片查看全阶段进度，点击「进入交付画布」下钻。
- **交付流程画布**：以 6 列画布展示「需求基线 → 设计方案 → Spec 包 → Plan 与编码 → Plan 检查 → Delivery 检查」的流转和待处理阻塞项，支持缩放、拖拽与「聚焦阻塞」；点击节点查看更新与审批信息、关联需求、检查项与任务明细。
- **文档预览与事件审计**：按文件树浏览全部 `.md` 产物（渲染预览、原文切换与大纲目录），并查看 `.sdd/events/<DLV-xxx>.jsonl` 的事件时间线。时间按浏览器本地时区显示。
- **只读、实时与离线安全**：
  - 服务默认只监听 `127.0.0.1`。局域网访问时，用 `--host <本机局域网 IP>` 绑定并通过同一个 IP 打开页面；监听 `0.0.0.0` 或 `::` 时，网卡 IP 不会加入允许的 Host 列表。
  - 只读接口校验 Host 和 Origin，拒绝跨站请求。错误信息不包含本机绝对路径。Markdown 预览限 2 MiB，页面脚本使用逐响应生成的 CSP nonce。
  - 界面通过 SSE 监听 `.sdd/` 与 `sdd/deliveries/` 的变更自动刷新。即使漏掉文件变更通知，手动刷新页面时快照缓存最多保留 5 秒。
  - 前端资源完全内嵌，不依赖外网 CDN，内网离线环境可直接使用。

## 5. 诊断、Git Hook 与 CI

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

**Git Hook：** 只运行快速的流程完整性校验。安装器不会覆盖 Git 当前生效的自定义 Hook 或 Hook 路径（包括全局设置）。Git linked worktree 默认共享仓库配置；多个 worktree 使用 `.githooks` 时，Git 从各自工作目录读取 Hook 文件。

**CI：** `npx sdd verify --ci` 分两类检查：

- **阻塞项：** 已记录的元数据、事件、审批 hash 和已完成的检查报告是否一致；审批确认强度是否满足项目要求；项目的 test、typecheck、build 是否通过。只要项目配置有效，这三项检查每次都会运行，单项最多等待 10 分钟，失败时显示日志尾部。
- **信息：** 进行中 Delivery 的当前 Gate 尚未通过，属于工作未完成，默认不让 CI 失败。

使用 `--strict-active` 可要求所有 Delivery 都已完成，适合 release 分支。

### 修复中断的操作

`npx sdd repair <id>` 默认只预览，加 `--apply` 才写入。它可以处理：

- 补齐缺失的派生目录。
- 本机进程已经退出且超过 60 秒的工作流锁：移出活动位置。
- 超过 60 秒的旧版空锁和遗留的锁暂存目录：清除。
- 工作流写到一半被中断，且事件和产物 hash 能验证的：补齐最后一次操作的元数据。

写入中断后，其他修改操作会被拒绝并提示先运行 `repair`。其他历史不一致需要人工检查。

### 常见问题

| 现象 | 处理 |
|---|---|
| Agent 找不到 Team SDD | 在消息里明确让它读取 `.agents/skills/team-sdd/SKILL.md` |
| 斜杠命令或 MCP 工具不可用 | 运行 `npx sdd doctor`，再按提示运行 `npx sdd agents sync --agents <宿主>`，然后重新打开项目 |
| 审批时没有弹出确认框 | 宿主不支持 MCP 表单，请本人在终端运行 `npx sdd approve <id> <artifact>` |
| 审批被拒绝，提示 `APPROVAL_HASH_CHANGED` | 确认之后文件被修改了，核对新版本后重新审批 |
| 提示 `APPROVAL_CONFIRMATION_TOO_WEAK` | 当前确认方式低于项目要求，改用确认框或交互终端 |
| 提示 `DELIVERY_MUTATION_IN_PROGRESS` | 另一个操作正在进行，稍后重试；提示锁已过期时运行 `npx sdd repair <id> --apply` |
| 提示 `WORKFLOW_WRITE_INTERRUPTED` | 运行 `npx sdd repair <id>` 预览，再加 `--apply` 修复 |
| 多个未完成交付，命令要求指定 ID | 用 `npx sdd list` 查看后显式传入 Delivery ID |
| Agent 适配或 MCP 配置有冲突 | 先运行 `doctor` 和 `agents sync`；不要覆盖现有 `.mcp.json` 或用户自定义的同名命令 |
