import { readFile, stat } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const actions = ['new', 'next', 'approve', 'status', 'doctor'];
const codeBuddyTools = {
  new: 'sdd_new',
  next: 'sdd_next',
  approve: 'sdd_approve',
  status: 'sdd_status',
} as const;
const claudeCommand = (action: string) => `templates/claude/commands/sdd/${action}.md`;
const codeBuddyCommand = (action: string) => `templates/codebuddy/.codebuddy/commands/sdd/${action}.md`;

describe('Team SDD project Agent templates', () => {
  it('keeps project Agent adapters only in published templates', async () => {
    await expect(stat('integrations/claude-code')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat('integrations/codebuddy')).rejects.toMatchObject({ code: 'ENOENT' });

    await expect(readFile(claudeCommand('new'), 'utf8')).resolves.toContain('Team SDD');
    await expect(readFile(codeBuddyCommand('new'), 'utf8')).resolves.toContain('Team SDD');
  });

  it.each(actions)('%s is available in the Claude and CodeBuddy project templates', async (action) => {
    await expect(readFile(claudeCommand(action), 'utf8')).resolves.toContain('Team SDD');
    await expect(readFile(codeBuddyCommand(action), 'utf8')).resolves.toContain('Team SDD');
  });

  it('keeps Claude commands governed by Core context and submission', async () => {
    const contents = await Promise.all([
      ...actions.map((action) => readFile(claudeCommand(action), 'utf8')),
      readFile('templates/claude/skills/team-sdd/SKILL.md', 'utf8'),
    ]);
    const text = contents.join('\n');

    expect(text).toContain('mcp__team-sdd__sdd_get_context');
    expect(text).toContain('mcp__team-sdd__sdd_submit_artifact');
    expect(text).toContain('Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.');
    expect(text).not.toMatch(/\b(?:Write|Append)\s+(?:to\s+)?(?:the\s+)?(?:\.sdd|Delivery metadata|Event Log)/);
  });

  it.each(Object.entries(codeBuddyTools))(
    '%s declares its governed CodeBuddy tool and required support tools',
    async (action, tool) => {
      const command = await readFile(codeBuddyCommand(action), 'utf8');

      expect(command).toContain('description:');
      expect(command).toContain('argument-hint:');
      expect(command).toContain(`mcp__team-sdd__${tool}`);
      expect(command).toContain('disable-model-invocation: true');
      if (action === 'next') {
        const tools = command.split('\n').find((line) => line.startsWith('allowed-tools:')) ?? '';
        for (const required of ['Read', 'Write', 'Bash', 'sdd_next', 'sdd_submit_artifact', 'sdd_select_execution']) {
          expect(tools).toContain(required);
        }
      } else if (action === 'approve') {
        const tools = command.split('\n').find((line) => line.startsWith('allowed-tools:')) ?? '';
        for (const required of ['Read', 'Bash(npx sdd *)', 'sdd_inspect', 'sdd_submit_artifact']) {
          expect(tools).toContain(required);
        }
        expect(tools).not.toMatch(/sdd_approve|sdd_decide_design/);
      } else {
        const tools = command.split('\n').find((line) => line.startsWith('allowed-tools:')) ?? '';
        expect(tools).toContain('Bash(npx sdd *)');
        expect(tools.split(',').map((entry) => entry.trim())).not.toContain('Bash');
      }
    },
  );

  it('prefers read-only MCP doctor with built CLI fallback without a Delivery argument', async () => {
    const command = await readFile(codeBuddyCommand('doctor'), 'utf8');

    expect(command).not.toContain('argument-hint:');
    expect(command).toContain('allowed-tools: mcp__team-sdd__sdd_doctor, Bash(node node_modules/@zbp/sdd/dist/cli.js doctor --json)');
    expect(command).toContain('mcp__team-sdd__sdd_doctor');
    expect(command).toContain('node node_modules/@zbp/sdd/dist/cli.js doctor --json');
    expect(command).not.toContain('$1');
  });

  it.each(['new', 'next', 'approve', 'status'])('%s prevents CodeBuddy from directly writing governed state', async (action) => {
    const command = await readFile(codeBuddyCommand(action), 'utf8');

    expect(command).toMatch(/do not directly change .*?(?:metadata|events?)/i);
  });

  it('keeps the CodeBuddy Skill governed by context and submission', async () => {
    const skill = await readFile('templates/codebuddy/.codebuddy/skills/team-sdd/SKILL.md', 'utf8');

    expect(skill).toContain('sdd_get_context');
    expect(skill).toContain('sdd_submit_artifact');
    expect(skill).toContain('`/sdd:doctor`');
    expect(skill).not.toMatch(/(?:write|append).*?(?:delivery\.yaml|events?)/i);
  });

  it('uses CodeBuddy approval positional arguments', async () => {
    const command = await readFile(codeBuddyCommand('approve'), 'utf8');

    expect(command).toContain('$1');
    expect(command).toContain('$2');
    expect(command).toContain('$3');
  });

  it.each([
    claudeCommand('approve'),
    codeBuddyCommand('approve'),
    'templates/codex/plugins/team-sdd/skills/sdd-approve/SKILL.md',
  ])('%s requires explicit approval inputs in the current conversation', async (path) => {
    await expect(readFile(path, 'utf8')).resolves.toContain(
      '只有用户在本次对话中明确表达对指定工件的批准意图后，才可发起审批确认。',
    );
  });

  it('documents distinct sources for host templates and shared Skills', async () => {
    const [readme, maintainers, integrations] = await Promise.all([
      readFile('README.md', 'utf8'),
      readFile('MAINTAINERS.md', 'utf8'),
      readFile('integrations/README.md', 'utf8'),
    ]);

    expect(readme).not.toContain('integrations/claude-code');
    expect(readme).not.toContain('integrations/codebuddy');
    expect(maintainers).toContain('`templates/` 维护宿主适配模板');
    expect(maintainers).toContain('`integrations/` 只保留源码调试说明');
    expect(maintainers).toContain('`plugins/team-sdd/skills/` 维护共享 Skill 及参考资料');
    expect(integrations).toContain('`../templates/`');
  });

  it('documents three-chapter onboarding and Agent-specific short commands', async () => {
    const readme = await readFile('README.md', 'utf8');

    expect(readme).toContain('## 1. 首次安装');
    expect(readme).toContain('## 2. 完成第一个 Delivery');
    expect(readme).toContain('## 3. Team SDD 工作流、治理与自定义');
    expect(readme).toContain('npx @zbp/sdd init --agents codebuddy --install');
    expect(readme).toContain('npx @zbp/sdd init --agents codex --install --register-codex');
    expect(readme).toContain('npx @zbp/sdd init --agents claude --install');
    expect(readme).toContain('/sdd:new');
    expect(readme).toContain('/sdd-new');
    expect(readme).toContain('### 更新 Team SDD');
    expect(readme).toContain('npm install -D @zbp/sdd@latest');
    expect(readme).toContain('### 可选：配置宿主原生命令与 MCP');
    expect(readme).toContain('### 1. 用自然语言创建交付');
    expect(readme).toContain('### 命令参考');
  });

  it('keeps maintenance instructions out of the user README', async () => {
    const [readme, maintainers] = await Promise.all([
      readFile('README.md', 'utf8'),
      readFile('MAINTAINERS.md', 'utf8'),
    ]);

    expect(readme).not.toContain('npm publish --registry=');
    expect(maintainers).toContain('npm publish --registry=');
    expect(maintainers).toContain('## 发布到 Nexus');
  });
});
