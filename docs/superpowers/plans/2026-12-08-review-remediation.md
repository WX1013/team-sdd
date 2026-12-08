# 审查问题修复 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**目标：** 修复 2026-12-08 代码审查中除"审批身份没有技术强制"以外的所有问题。审批问题由 `2026-12-08-approval-confirmation.md` 单独处理。

**范围：** 分为四组，组间相互独立，可以分别提交或并行：

| 组 | 内容 | 优先级 |
|---|---|---|
| A | UI 安全与显示正确性（`src/ui/`） | 高（安全）/ 中 |
| B | CI 语义（`src/audit/`） | 高，**需先拍板** |
| C | 工作流引擎（`src/workflow/`、`src/domain/`） | 中 |
| D | Gate 规则与代码清理（`src/gates/` 等） | 低 |

**技术栈：** TypeScript、Node `http`、zod、Vitest。

## 全局约束

- 不改变已完成 Delivery 的历史：不改写事件、不改写已记录的 hash。存量仓库升级后 `sdd verify` 结果不应变差，除非它确实暴露了真实问题。
- 每个 Task 先写失败测试，再实现。
- 与审批计划的交叉点：
  - 审批计划 Task 7 已包含"UI 审批事件名匹配"的修复，本计划 A3 不重复做。先合入的一方负责修，另一方 rebase 时删掉对应步骤。
  - 审批计划 Task 2 会改 `service.approve`，本计划 D4（不再原地修改对象）若后做，需在其基础上改。

## 与审批计划的执行顺序

- A 组（UI）和 B 组（CI）与审批计划不冲突，可以立即并行。
- C 组改 `service.ts` 的 submit 和写入路径，与审批计划 Task 2 同文件不同函数，建议在审批计划 Task 2 合入后再做，避免冲突。
- D 组任意时间。

---

## A 组：UI

### Task A1：拒绝非本机 Host 与跨站 Origin（DNS rebinding）

**文件：** 修改 `src/ui/server.ts`；测试 `tests/ui.test.ts`

- [x] 在 `handleRequest` 开头校验 `Host` 头：只接受 `127.0.0.1:<实际端口>`、`localhost:<实际端口>`、`[::1]:<实际端口>`。若用户显式传了 `--host`，额外接受该值。其他一律返回 421 或 403，响应体不含任何工作区信息。
- [x] 若请求带 `Origin` 头，它必须与允许的 Host 同源，否则 403。`Sec-Fetch-Site: cross-site` 也直接拒绝。
- [x] 默认端口保持 4173，但端口被占用时改为自动换端口（若当前已是这样则只加测试）。
- [x] 测试：伪造 `Host: evil.test:4173` 访问 `/api/snapshot`、`/api/deliveries/.../markdown`、`/api/events` 全部被拒；合法 Host 正常；跨站 Origin 被拒。

### Task A2：收紧错误响应与读文件上限

**文件：** 修改 `src/ui/server.ts`、`src/ui/read-model.ts`；测试 `tests/ui.test.ts`

- [x] 500 响应只返回固定文案和错误码，原始 `error.message` 只写到服务端 stderr。
- [x] `/api/snapshot` 的 `workspace.rootPath` 改为只返回目录名，或在 UI 确有需要时保留但确认 A1 已生效。（实现时先 grep 前端是否使用 `rootPath`。）
- [x] `readDeliveryMarkdownFile` 先 `lstat` 检查大小，超过 2 MiB 返回 `ARTIFACT_TOO_LARGE`，不读入内存。
- [x] `decodeURIComponent` 遇到非法 `%` 序列时返回 400，而不是 500。
- [x] 测试：500 不泄露路径；超大文件被拒；`/api/deliveries/%E0%A4%A/markdown` 返回 400。

### Task A3：时间线事件映射修正

**文件：** 修改 `src/ui/read-model.ts`；测试 `tests/ui.test.ts`

- [x] （若审批计划 Task 7 尚未合入）`summarizeEvent` 匹配 `requirement.approved`、`design.approved`、`spec.approved`，从事件类型取工件名，从 `metadata.hash` 取 hash。
- [x] `spec.transitioned` 从 `metadata.previousState` / `metadata.nextState` 读取前后状态；`delivery.transitioned` 继续读顶层字段。`tone` 判断同步修改。
- [x] `spec.created` 不再读不存在的 `meta.title`，改为从 `delivery.specs` 按 `specId` 查标题；查不到时只显示 ID。
- [x] 补上 `spec.reviewed`、`check.failed`、`delivery.completed` 的中文描述，避免落入 muted 默认分支。
- [x] 排序：先按 `occurredAt` 倒序，时间相同时按事件在日志中的原始下标倒序，保证 READY→PLAN 排在 PLAN→CODE 之后（即列表中 PLAN→CODE 在上）。`latestEvent` 随之正确。
- [x] 测试：构造一条完整 Delivery 的事件流，断言 `events[]` 每一项的 `detail` 与顺序。

### Task A4：显示 Spec 与 Design 的审批失效

**文件：** 修改 `src/ui/read-model.ts`、`src/ui/frontend-js.ts`；测试 `tests/ui.test.ts`

- [x] Spec 审批是整组的，在 Spec 拆分阶段卡片（或 Spec 列表头部）显示一次 `toApprovalView(delivery.approvals.spec, approvalsCurrent.spec)`，不要挂到每个 Spec 上。
- [x] 确认 Design 审批卡片使用 `approvalsCurrent.design`。
- [x] 失效时显示"审批失效，文件在审批后被修改"。
- [x] 测试：批准后修改 `spec.md` 和 `design.md`，快照中对应审批 `valid: false`。

### Task A5：配置损坏不应拖垮全部 Delivery

**文件：** 修改 `src/ui/read-model.ts`（必要时 `src/workflow/service.ts` 的 `inspect`）；测试 `tests/ui.test.ts`

- [x] `buildWorkspaceSnapshot` 先单独读一次配置。若配置无效，在快照顶层加 `configError: { code, message }`，并让后续 `inspect` 使用默认配置继续构建各 Delivery。
  - 实现方式二选一，执行时选改动小的：给 `inspect` 增加可选参数 `config`，或在 read-model 中捕获配置错误后不调用 `nextFor`、改为调用不依赖配置的部分。
- [x] 前端在顶部显示配置错误横幅。
- [x] 测试：写入非法 `.sdd/config.yaml`，快照中 Delivery 仍在 `deliveries` 里，`configError` 有值。

### Task A6：Markdown 渲染与 CSP

**文件：** 修改 `src/ui/frontend-js.ts`、`src/ui/frontend-html.ts`、`src/ui/server.ts`；测试 `tests/ui.test.ts`

- [x] `renderInlineMarkdown`：链接和行内代码一样先替换成占位符，PASS、FAIL、ID、强调等替换只作用于文本，最后再还原占位符。
- [x] URL 白名单去掉对 `//host` 的放行：`/` 开头时要求第二个字符不是 `/`。
- [x] CSP 改为每次响应生成随机 nonce：`script-src 'nonce-<随机值>'`，HTML 中的内联 `<script>` 带上同一 nonce。`style-src` 同理，若内联 `style=` 属性太多导致改动大，`style-src` 暂保留 `'unsafe-inline'`，在计划完成说明中注明。
- [x] 测试：`renderMarkdownHtml` 处理 `[x](#PASS y)`、`[x](javascript:alert(1))`、`[x](//evil.test)`、`<script>`，输出中 `href` 值不含 `<`，不出现 `javascript:` 和 `//evil.test`；HTML 响应头的 nonce 与页面中一致且每次不同。

### Task A7：快照性能与一致性

**文件：** 修改 `src/ui/server.ts`、`src/ui/read-model.ts`；测试 `tests/ui.test.ts`

- [x] 服务端缓存最近一次快照，文件变更时置为失效；多个 SSE 客户端同时请求时共用同一次构建（单个进行中的 Promise）。
- [x] `buildDeliveryView` 复用 `inspect` 已计算的结果，不再重复跑 Gate。执行时先确认哪些字段是二次计算，只去掉重复部分。
- [x] 多个 Delivery 的构建改为有限并发（例如 4）。
- [x] 读取时若发现 `.workflow-mutation.lock` 存在，快照标记该 Delivery `updating: true`，前端显示"更新中"，等下一次变更事件再刷新。
- [x] 测试：连续触发 10 次变更、3 个客户端，`buildWorkspaceSnapshot` 调用次数受控（用 spy）；存在锁目录时 `updating: true`。

### Task A8：其余显示细节

**文件：** 修改 `src/ui/read-model.ts`；测试 `tests/ui.test.ts`

- [x] Plan 进度：只统计 `### Task` 章节内的复选框；没有复选框时，CODE 阶段按 `### Task` 标题数显示"N 个任务，进行中"，不再显示 0/N。
- [x] 覆盖率：需求中没有任何 REQ 编号时显示"未定义需求编号"，而不是 100%。
- [x] 时间显示带年份（不同年时）并注明时区，或者直接用 ISO 日期加本地时间。
- [x] `safeReadFileMeta` 区分 `ENOENT`（尚未创建）与 `PROJECT_PATH_UNSAFE`（显示"路径不安全"）。
- [x] 测试：各项一条。

---

## B 组：CI 语义

### Task B0：决策（需要负责人确认后才能开始 B1）

当前行为：CI 模式下每个 Delivery 都跑当前阶段的 Gate。只要有一个进行中的 Delivery，CI 就失败，并且 test、typecheck、build 被跳过。

推荐决策（执行前请确认或修改）：

- CI 校验两件事：**已经发生的状态是否合法**（元数据、事件、已记录的审批 hash、已完成 Spec 的报告），以及**项目检查命令是否通过**。
- 进行中 Delivery 的当前 Gate 未通过属于"工作未完成"，不算 CI 失败，只在输出中列为信息。
- 项目检查命令始终运行，与审计 findings 是否为空无关。
- 提供 `sdd verify --ci --strict-active`，供想要"有未完成 Delivery 就不准合并"的团队在特定分支（如 release）上使用。

- [x] 在本文件此处记录最终决策与日期。

**决策（2026-12-08）：** 采纳上述推荐决策，不做修改。B1、B2 可以开始。

### Task B1：拆分 CI 审计结果

**文件：** 修改 `src/audit/repository-audit.ts`、`src/audit/types.ts`、`src/cli.ts`；测试 `tests/audit/repository-audit.test.ts`、`tests/audit/ci-checks.test.ts`、`tests/cli.test.ts`

- [x] `AuditFinding` 增加 `severity: 'error' | 'info'`（默认 `error`）。`evaluateActiveGate` 的 findings 在非 strict 模式下标为 `info`，但**以下情况仍为 error**：已审批工件的 hash 失效（`*_APPROVAL_STALE`）、已完成 Spec 的报告被改动、事件与元数据不一致。
- [x] `AuditResult.ok` 只看 `error` 级别。
- [x] `runCiChecks` 无条件运行。结果作为 error 级 finding 合并。
- [x] `auditRepository` 接收 `strictActive?: boolean`；CLI 增加 `--strict-active`。
- [x] CLI 输出分两段："阻塞"和"进行中（信息）"。
- [x] 测试：
  - 改写现有用例 `runs the active Gate for every Delivery in CI mode`：默认模式下 `ok: true`，两条 Gate findings 为 `info`；`strictActive` 时 `ok: false`。
  - 有进行中 Delivery 时 CI 检查命令仍被执行（失败的 test 脚本能让 CI 失败）。
  - 审批后修改 `requirement.md`，默认模式下仍为 error。

### Task B2：同步 CI 模板与文档

**文件：** 修改 `.github/workflows/team-sdd.yml`（若需要）、`README.md`；测试 `tests/ci-workflow.test.ts`

- [x] README 说明 CI 的两类检查和 `--strict-active` 的用法。
- [x] 若项目安装器会生成 CI 模板，同步更新并补测试。

---

## C 组：工作流引擎

### Task C1：Spec 提交不再需要 specId

**文件：** 修改 `src/workflow/service.ts`、`src/mcp/tools.ts`、`src/cli.ts`、相关 Skill 和命令模板；测试 `tests/workflow/delivery-submission.test.ts`、`tests/mcp/tools.test.ts`、`tests/agents/template-contract.test.ts`

- [x] `submitArtifact({ kind: 'spec' })` 中 `specId` 改为可选。若传入则仍校验存在（向后兼容），但不再要求。
- [x] 事件 `artifact.submitted` 对 `kind: 'spec'` 记录 `specSetHash`（即 `hashSpecSet`），不再记录单个 Spec 的 hash。
- [x] 审计 `eventFieldError` 放宽：`kind: 'spec'` 时 `specId` 可缺省。旧事件（带 `specId`）继续合法。
- [x] Skill 与命令模板删除"按 Context 传入该组的一个 Spec ID"的说明。
- [x] 测试：不传 `specId` 能推进；传了也能推进；新旧两种事件都能通过审计。

### Task C2：AC 只保留一个来源

**文件：** 修改 `src/gates/specs.ts`；测试 `tests/gates/specs.test.ts`

推荐：以 `spec.md` 正文为准，`delivery.yaml` 中的 `acceptanceCriteria` 视为创建时的初始值。

- [x] Spec Gate 比对两者：正文中的 AC 集合与元数据不一致时报 `SPEC_AC_METADATA_MISMATCH`，提示通过 Core 命令同步（见 C4 的 `spec update`）。
- [x] UI 的 AC 兜底逻辑保持不变。
- [x] 测试：删掉正文一个 AC 后 Spec Gate 失败。
- 备注：已完成（DONE）的 Spec 不做此比对，避免存量仓库变红。

### Task C3：Spec 状态迁移经过 transitionSpec

**文件：** 修改 `src/workflow/service.ts`；测试 `tests/workflow/spec-execution.test.ts`

- [x] Plan 提交：依次调用 `transitionSpec('READY','PLAN')`、`transitionSpec('PLAN','CODE')`，再写入 CODE。
- [x] Check 提交：依次调用 `transitionSpec('CODE','CHECK')`、`transitionSpec('CHECK','DONE')`。
- [x] 删除 `artifactForActivity`、`evaluate()` 中因 Spec 永远不会停在 PLAN 或 CHECK 而不可达的分支，或在注释中说明保留原因（若 Delivery 级 CHECK 仍需要该分支则保留）。执行时先确认分支是否确实不可达。
- [x] 测试：直接构造 `state: 'PLAN'` 的 Spec 提交 Check 时报 `CHECK_SUBMISSION_NOT_ALLOWED`（已有行为，补断言）；迁移函数被调用（用非法初始状态触发 `ILLEGAL_SPEC_TRANSITION`）。

### Task C4：SPEC 阶段可以删除和修改 Spec

**文件：** 修改 `src/workflow/service.ts`、`src/mcp/tools.ts`、`src/mcp/server.ts`、`src/cli.ts`、`src/audit/repository-audit.ts`；测试 `tests/workflow/spec-pack-creation.test.ts`、`tests/audit/repository-audit.test.ts`

- [x] 新增 `updateSpecPack({ deliveryId, id, title?, dependencies?, acceptanceCriteria? })` 与 `removeSpecPack({ deliveryId, id })`，仅在 Delivery 为 SPEC 状态时允许。
- [x] 删除时：被其他 Spec 依赖则拒绝（`SPEC_HAS_DEPENDENTS`）；spec 目录移到 `specs/.removed/<id>-<时间戳>/`，不直接删除文件。
- [x] 两个操作都会使现有 Spec 审批失效（hash 本来就会变，确认无需额外处理）。
- [x] 事件：`spec.updated`、`spec.removed`。审计的事件校验与 Spec 历史重放支持这两种事件；`.removed` 目录不报 `SPEC_DIRECTORY_INVALID`。
- [x] CLI：`sdd spec update`、`sdd spec remove`；MCP：`sdd_spec_update`、`sdd_spec_remove`。
- [x] 测试：正常修改与删除；非 SPEC 状态被拒；有依赖时删除被拒；删除后审计通过。

### Task C5：写入顺序与锁的崩溃恢复

**文件：** 修改 `src/workflow/service.ts`、`src/audit/repository-audit.ts`；测试 `tests/workflow/service.test.ts`、`tests/audit/repository-audit.test.ts`

- [x] 统一写入顺序为"先追加事件，再保存元数据"。涉及 `advanceDelivery`、`decideDesign`、`selectExecution`、`createSpecPack`、`approve`、Plan 与 Check 提交分支。Plan 分支目前在保存前后各写一次事件，合并为保存前一次 `appendMany`。
- [x] 审计识别"事件领先元数据一步"：最新事件描述的状态比元数据多走一步时，报 `WORKFLOW_WRITE_INTERRUPTED`（而不是笼统的 `EVENT_*_INVALID`），nextStep 指向 `sdd repair <id> --apply`。
- [x] `repair --apply` 支持这一种情况：按最新事件补齐元数据。只处理"领先一步"，其他不一致仍要求人工处理。
- [x] 锁目录内写入 `owner.json`（pid、主机名、创建时间）。获取锁超时时，若 pid 在本机已不存在且锁超过 60 秒，报错信息中明确说明"锁已过期，可运行 `sdd repair <id> --apply` 清除"；`repair --apply` 负责清除过期锁。不自动删除锁。
- [x] 测试：模拟事件写入后、元数据保存前抛错，审计报 `WORKFLOW_WRITE_INTERRUPTED`，repair 后审计通过；过期锁被识别和清除；未过期的锁不被清除。

---

## D 组：Gate 规则与清理

### Task D1：Check Gate 占位符检测统一

**文件：** 修改 `src/gates/specs.ts`、`src/skills/templates.ts`；测试 `tests/gates/specs.test.ts`、`tests/skills/registry.test.ts`

- [x] 删除 `evaluateCheckGate` 中硬编码的中文占位符正则，改为调用 `findUnfilledTemplatePlaceholder`。
- [x] 确认 `templatePlaceholderRegex` 覆盖 Check 模板中所有 `<...>` 提示语。补一个测试：遍历渲染出的 Check 模板，原样提交时 Gate 必须报 `CHECK_TEMPLATE_UNFILLED`。这个测试能防止以后改模板文案时漏掉。

### Task D2：PASS 证据规则统一

**文件：** 修改 `src/workflow/service.ts`（或把 `validEvidence` 移到 `src/gates/specs.ts`）；测试 `tests/workflow/spec-execution.test.ts`

- [x] Spec Check 的 `evidence`（tests、build、staticChecks）改为要求明确的 PASS（复用 `statusWithPrefix` 的判断），与 Delivery Check 一致。
- [x] 兼容：`"npm test PASS"`、`"Tests: PASS"`、`"PASS: 42 tests"` 都算通过；`"looks fine"` 不算。执行时先确认现有 Skill 模板引导 Agent 写的格式，确保不会让正常流程失败。
- [x] 测试：各种写法一条。

### Task D3：assessDesign 输入校验

**文件：** 修改 `src/workflow/service.ts`；测试 `tests/workflow/service.test.ts`

- [x] APPLICATION_INIT 分支同样校验 `reason` 非空、`impacts` 合法，并返回去除首尾空格的 `reason`。

### Task D4：approve 不再原地修改读出的对象

**文件：** 修改 `src/workflow/service.ts`

- [x] 改为 `const updated = { ...delivery, approvals: { ...delivery.approvals, [artifact]: approval } }` 再保存。若审批计划 Task 2 已改写此函数，在其基础上调整。

### Task D5：合并重复的执行配置方法

**文件：** 修改 `src/workflow/service.ts`、`src/cli.ts`、`src/index.ts`；测试 `tests/workflow/execution-choice.test.ts`

- [x] `setExecutionStrategy` 改为调用 `setExecutionDefaults({ delegation })`，并标记 `@deprecated`。`index.ts` 若对外导出了服务类型，保留方法签名以免破坏使用方。
- [x] 修正 `errorMessage` 的缩进（`service.ts` 第 295 行）。

---

## 收尾

- [x] 运行 `npm test`、`npm run typecheck`、`npm run build`。
- [x] 用一个存量仓库（包含已完成的 Delivery）运行 `sdd verify --ci`，确认升级后结果不会变差。
- [x] 更新 README 中受影响的章节：CI 语义、`spec update/remove`、`repair` 的新能力、UI 的安全说明。

## 依赖顺序

- A1 → A2；A3 到 A8 之间相互独立，A6 建议在 A1 之后。
- B0（决策）→ B1 → B2。
- C1、C2、C3 独立；C4 依赖 C2（AC 同步通过 `spec update` 完成）；C5 最后做，因为它会改动 C 组其他 Task 也碰到的写入代码。
- D 组任意顺序。


## 实施记录

- 审批计划已经提交，A3 沿用已有的审批事件映射，A4 沿用已有的整组 Spec 审批位置。
- UI 脚本使用逐响应 nonce。样式仍使用 `style-src 'unsafe-inline'`，供现有画布和控件的内联样式使用。无复选框的编码任务以任务数显示进度。
- CI 依赖有效的项目配置来选择检查命令。严格模式也会阻塞当前 Gate 已通过、但状态仍未完成的 Delivery。
- Spec 的 AC 以正文为准，更新命令校验并同步 AC 编号。依赖更新同时修改正文和元数据。对存量 PLAN 或 CHECK 状态，继续提供读取和诊断。
- 恢复只重放最后一笔有完整事件、前后元数据指纹可验证的操作。修复会将已确认过期的锁目录移出活动位置，保留原 owner 记录，避免并发修复移动新锁。独立审查发现的先改 Spec 文件和遗留修复声明问题已加入回归测试。
- 兼容性用审批提交 `204ae2e` 生成的独立项目验证。其 DONE Delivery 含旧式带 Spec ID 的提交事件。旧版 CI、新版默认和严格 CI 均通过，`delivery.yaml` 和事件日志的 SHA-256 校验值一致。
