# MCP 审批确认的宿主验证

在临时 Git 仓库中启动 SDK 1.30 的 stdio MCP 探针。探针记录宿主的初始化能力，发出带 `decision` 枚举和 `name` 文本的表单，只把 `accept`、`decline` 或 `cancel` 状态返回给 Agent。测试响应均由隔离脚本提供。

| 宿主 | elicitation 实测 | 工具权限配置 |
|---|---|---|
| Claude Code 2.1.337 | 声明 `form` 和 `url`。普通非交互会话停在工具权限阶段。在临时设置中为只读探针授予工具权限，并用 `Elicitation` hook 分别应答，三个结果均到达 MCP 服务。交互界面待实测。 | 安装与同步将两个审批工具加入项目 `.claude/settings.json` 的 `permissions.ask`。卸载只移除安装时新增的条目。 |
| Codex CLI 0.174.0 | 声明 `form` 和 `url`。`codex exec` 无法完成交互许可。App Server 通过 `mcpServer/elicitation/request` 发出权限提示和探针表单，独立客户端提交的三个结果均到达 MCP 服务。桌面和终端 UI 待手动确认。 | 项目和独立插件的 MCP 配置为两个审批工具指定 `approval_mode: prompt`。Codex 也支持通过 `config.toml` 为已安装插件设置工具级权限。 |
| CodeBuddy | 当前环境中无可调用的客户端，未测握手、表单或回复。 | 根据 CLI 文档，在项目 `.codebuddy/settings.json` 中配置两个工具的 `permissions.ask`。IDE 的有效提示由会话策略决定。 |
| Cursor | 当前环境中无可调用的客户端，未测握手、表单或回复。 | 可在宿主中管理 MCP 自动运行。缺少已验证的项目级逐工具强制询问机制，安装器仅配置 MCP 连接。宿主无法询问时，使用交互式 CLI 完成强确认。 |

Codex App Server 的测试客户端已用实际 Team SDD MCP 工具批准临时 Requirement。`sdd inspect` 显示 `requirement: current · Synthetic Reviewer · elicitation (strong)`，记录采用表单姓名。另用终端 PTY 验证了 CLI 仍要求输入 hash 前缀，记录为 `cli-tty`。

## 确认的信任边界

MCP 工具调用参数与表单应答通过不同的协议消息传递。当前服务校验表单应答，工具参数无法充当表单应答。探针工具结果仅返回状态，实际审批结果会返回最终审批人，便于向用户汇报。测试未检查厂商模型请求中的完整上下文。

可编程宿主、Claude Code 的 Elicitation hook 或终端自动化都可以代为回应。确认方式描述了已使用的通道，可信度取决于宿主、设置和执行环境。无表单时，只有会话项目明确配置审批询问规则的 Claude Code 可以使用 `host-permission`。普通 MCP 工具请求不携带实际弹出许可提示的凭证。Codex、CodeBuddy 和 Cursor 的无表单会话使用交互式 CLI。这一路径在权限询问通过后才计算 hash。使用真实交互入口验收时，请由审批人操作确认界面。

- Claude Code 的表单与工具权限说明见 [MCP 文档](https://code.claude.com/docs/en/mcp)、[权限文档](https://code.claude.com/docs/en/permissions) 和 [Elicitation hook 文档](https://code.claude.com/docs/en/hooks#elicitation)。
- Codex 的配置和 App Server 协议见 [插件 MCP 配置](https://developers.openai.com/plugins/build/plugins) 和 [App Server](https://learn.chatgpt.com/docs/app-server)。
- CodeBuddy 的设置见 [CLI 权限规则](https://www.codebuddy.cn/docs/cli/permissions) 和 [IDE MCP](https://www.codebuddy.cn/docs/ide/User-guide/MCP)。
- Cursor 的历史宿主权限说明见 [Cursor 社区的 MCP allowlist 讨论](https://forum.cursor.com/t/permissions-json-does-not-appear-to-control-the-effective-allowlist/167877/7)。
