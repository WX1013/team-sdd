import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { defaultProjectConfig, writeProjectConfig } from '../src/config/project-config.js';
import { requirementPath, sha256 } from '../src/artifacts/artifact-store.js';
import { createSddService } from '../src/workflow/service.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-cli-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('sdd CLI', () => {
  it('reports active CI findings as information unless strict mode is selected', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init({ checksPreset: 'node' });
    await service.createDelivery({ title: 'Draft', type: 'APPLICATION_INIT' });
    await writeFile(join(root, 'package.json'), JSON.stringify({
      scripts: { test: 'node -v', typecheck: 'node -v', build: 'node -v' },
    }));
    await expect(runCli(['verify', '--ci'], root)).resolves.toMatchObject({
      exitCode: 0, stdout: expect.stringContaining('进行中（信息）'),
    });
    await expect(runCli(['verify', '--ci', '--strict-active'], root)).resolves.toMatchObject({
      exitCode: 2, stderr: expect.stringContaining('阻塞'),
    });
    await expect(runCli(['verify', '--hook', '--strict-active'], root)).resolves.toMatchObject({
      exitCode: 1, stderr: expect.stringContaining('--strict-active requires --ci'),
    });
  });

  it('requires the hash prefix in a TTY and defaults to the Git identity', async () => {
    const root = await createRoot();
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Git Reviewer'], { cwd: root });
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    const path = requirementPath(root, deliveryId);
    await writeFile(path, '# Requirement');
    const prefix = sha256('# Requirement').slice(7);
    const args = ['approve', deliveryId, 'requirement', '--yes'];
    await expect(runCli(args, root, { isInteractive: true, prompt: async () => 'wrong' })).resolves.toMatchObject({
      exitCode: 1, stderr: expect.stringContaining('APPROVAL_DECLINED'),
    });
    await expect(runCli(args, root, { isInteractive: true, prompt: async (message) => {
      expect(message).toContain(path);
      expect(message).toContain(prefix.slice(0, 8));
      return prefix.slice(0, 6);
    } })).resolves.toMatchObject({ exitCode: 0 });
    expect((await service.getStatus({ deliveryId })).delivery.approvals.requirement).toMatchObject({
      confirmation: 'cli-tty', approvedBy: 'Git Reviewer',
    });
    expect((await runCli(['inspect', deliveryId], root)).stdout).toContain('requirement: current · Git Reviewer · cli-tty (strong)');
  });

  it('requires --yes outside a TTY and honors the minimum strength for both commands', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    await writeFile(requirementPath(root, deliveryId), '# Requirement');
    const approve = ['approve', deliveryId, 'requirement', '--by', 'Reviewer'];
    const decide = ['design', 'decide', deliveryId, '--by', 'Reviewer', '--required', 'false', '--reason', 'Reviewed'];
    const dependencies = { isInteractive: false };
    for (const args of [approve, decide]) {
      await expect(runCli(args, root, dependencies)).resolves.toMatchObject({
        exitCode: 1, stderr: expect.stringContaining('APPROVAL_CONFIRMATION_REQUIRED'),
      });
      await expect(runCli([...args, '--yes'], root, dependencies)).resolves.toMatchObject({
        exitCode: 1, stderr: expect.stringContaining('APPROVAL_CONFIRMATION_TOO_WEAK'),
      });
    }
    expect(await service.events({ deliveryId })).toHaveLength(1);
    await writeProjectConfig(root, { ...defaultProjectConfig, approval: { minimumConfirmation: 'weak' } });
    for (const args of [approve, decide]) {
      await expect(runCli([...args, '--yes'], root, dependencies)).resolves.toMatchObject({ exitCode: 0 });
    }
    const { delivery } = await service.getStatus({ deliveryId });
    expect(delivery.approvals.requirement?.confirmation).toBe('cli-non-tty');
    expect(delivery.design?.confirmation).toBe('cli-non-tty');
    await writeProjectConfig(root, { ...defaultProjectConfig, approval: { minimumConfirmation: 'strong' } });
    for (const args of [approve, decide]) {
      await expect(runCli([...args, '--yes'], root, dependencies)).resolves.toMatchObject({
        exitCode: 1, stderr: expect.stringContaining('APPROVAL_CONFIRMATION_TOO_WEAK'),
      });
    }
  });

  it('creates a numbered Delivery and resolves read-only commands without an ID', async () => {
    const root = await createRoot();
    const result = await runCli(['new', '--title', 'Records', '--type', 'APPLICATION_INIT'], root);
    expect(result).toMatchObject({ exitCode: 0, stdout: 'Created DLV-001.\n' });
    const status = await runCli(['status', '--json'], root);
    expect(JSON.parse(status.stdout).delivery.id).toBe('DLV-001');
    await expect(runCli(['next'], root)).resolves.toMatchObject({ exitCode: 0, stdout: expect.stringContaining('Delivery: DLV-001') });
    const context = await runCli(['agent', 'context', '--json'], root);
    expect(JSON.parse(context.stdout).deliveryId).toBe('DLV-001');
    await expect(runCli(['approve', 'requirement', '--by', 'Reviewer'], root)).resolves.toMatchObject({ exitCode: 1 });
  });

  it.each([[], ['agents']].map((prefix) => ({ prefix })))('prints help without an error exit ($prefix)', async ({ prefix }) => {
    const result = await runCli([...prefix, '--help'], await createRoot());
    expect(result).toMatchObject({ exitCode: 0, stderr: '', stdout: expect.stringContaining('Usage:') });
  });

  it('rejects invalid Delivery types without consuming the ID or writing events', async () => {
    const root = await createRoot();
    const args = ['new', 'DLV-001', '--title', 'Records', '--type'];
    expect(await runCli([...args, 'FEATUER_CHANGE'], root)).toMatchObject({
      exitCode: 1, stderr: expect.stringContaining('Delivery type must be'),
    });
    await expect(readFile(join(root, '.sdd/events/DLV-001.jsonl'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await runCli([...args, 'FEATURE_CHANGE'], root)).toMatchObject({ exitCode: 0 });
  });

  it('creates and reports a Delivery through the CLI', async () => {
    const root = await createRoot();
    const created = await runCli(['new', 'DLV-001', '--title', 'Student records', '--type', 'APPLICATION_INIT'], root);
    const status = await runCli(['status', 'DLV-001'], root);

    expect(created.exitCode).toBe(0);
    expect(status.stdout).toContain('DLV-001 · Student records');
    expect(status.stdout).toContain('Requirement');
  });

  it('returns an actionable Gate finding for a blocked verification', async () => {
    const root = await createRoot();
    await runCli(['new', 'DLV-001', '--title', 'Student records', '--type', 'APPLICATION_INIT'], root);
    const path = join(root, 'sdd/deliveries/DLV-001/requirement.md');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords');

    const result = await runCli(['verify', 'DLV-001'], root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('Requirement baseline is missing');
  });

  it('creates a Spec Pack and returns Gate findings through CLI submission', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'FEATURE_CHANGE' });
    await service.decideDesign({ confirmation: 'cli-tty', deliveryId: 'DLV-001', required: false, reason: 'Small change', approvedBy: 'reviewer' });
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved');
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' });

    const created = await runCli(['spec', 'create', 'DLV-001', 'SP-001', '--title', 'Records'], root);
    const submitted = await runCli(['submit', 'DLV-001', 'spec', '--spec', 'SP-001'], root);

    expect(created.exitCode).toBe(0);
    expect(submitted.exitCode).toBe(2);
    expect(submitted.stderr).toContain('Spec Pack set has no current human approval');
  });

  it('prints machine-readable Agent Context for a Codex-capable runtime', async () => {
    const root = await createRoot();
    await runCli(['new', 'DLV-001', '--title', 'Records', '--type', 'APPLICATION_INIT'], root);

    const result = await runCli(['agent', 'context', 'DLV-001', '--json', '--subagents', '--skills', '--worktrees', '--mcp'], root);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ execution: 'inline', logicalSkill: 'requirement-analysis' });
  });

  it('explains a disabled file-write capability in prompt output', async () => {
    const root = await createRoot();
    await runCli(['new', 'DLV-001', '--title', 'Records', '--type', 'APPLICATION_INIT'], root);

    const result = await runCli(['agent', 'context', 'DLV-001', '--no-file-write'], root);

    expect(result.stdout).toContain('## Capability gaps\n- fileWrite');
  });

  it('prints the resolved non-mutating Skill runtime from next', async () => {
    const root = await createRoot();
    await runCli(['new', 'DLV-001', '--title', 'Records', '--type', 'APPLICATION_INIT'], root);

    const result = await runCli(['next', 'DLV-001'], root);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Provider: team-sdd');
    expect(result.stdout).toContain('Skills: requirement');
    expect(result.stdout).toContain('Adapter: prompt');
  });

  it('shows active Plan task progress in status without changing workflow state', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'FEATURE_CHANGE' });
    const deliveryPath = join(root, 'sdd/deliveries/DLV-001/delivery.yaml');
    await mkdir(join(deliveryPath, '..', 'specs', 'SP-001'), { recursive: true });
    await writeFile(deliveryPath, 'id: DLV-001\ntitle: Records\ntype: FEATURE_CHANGE\nstate: EXECUTION\ndesign:\n  required: false\n  reason: Small\napprovals: {}\nspecs:\n  - id: SP-001\n    title: Records\n    state: CODE\n    dependencies: []\n    acceptanceCriteria: [AC-001]\n');
    await writeFile(join(root, 'sdd/deliveries/DLV-001/specs/SP-001/plan.md'), '### Task 1: A\n- [x] Test\n\n### Task 2: B\n- [ ] Verify');

    const result = await runCli(['status', 'DLV-001'], root);

    expect(result.stdout).toContain('Plan\n────────────────────\n1 / 2 tasks');
  });

  it('keeps Design assessment separate from a human CLI decision', async () => {
    const root = await createRoot();
    await runCli(['new', 'DLV-001', '--title', 'Records', '--type', 'FEATURE_CHANGE'], root);

    const assessment = await runCli(['design', 'assess', 'DLV-001', '--impact', 'public_api_change', '--reason', 'Adds endpoint'], root);
    const decision = await runCli(['design', 'decide', 'DLV-001', '--required', 'true', '--reason', 'Human reviewed', '--by', 'reviewer'], root, {
      isInteractive: true,
      prompt: async (message) => message.match(/SHA-256: ([a-f0-9]{6})/)![1]!,
    });

    expect(assessment.stdout).toContain('Design recommendation: RECOMMENDED');
    expect(decision.stdout).toContain('Recorded human Design decision');
    await expect(createSddService({ root }).getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ delivery: { design: { required: true } } });
  });

  it('prints a Requirement template with all writing-contract headings', async () => {
    const root = await createRoot();
    await runCli(['new', 'DLV-001', '--title', 'Records', '--type', 'APPLICATION_INIT'], root);

    const result = await runCli(['template', 'requirement', 'DLV-001'], root);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('## 业务规则');
    expect(result.stdout).not.toMatch(/\b(TBD|TODO)\b/i);
  });

  it('lists all Deliveries in plain text and JSON formats', async () => {
    const root = await createRoot();
    const empty = await runCli(['list'], root);
    expect(empty.exitCode).toBe(0);
    expect(empty.stdout).toContain('No Deliveries found.');

    await runCli(['new', 'DLV-002', '--title', 'CSV export', '--type', 'FEATURE_CHANGE'], root);
    await runCli(['new', 'DLV-001', '--title', 'Student records', '--type', 'APPLICATION_INIT'], root);

    const text = await runCli(['list'], root);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain('DLV-001 · Student records · APPLICATION_INIT · REQUIREMENT');
    expect(text.stdout).toContain('DLV-002 · CSV export · FEATURE_CHANGE · REQUIREMENT');
    expect(text.stdout.indexOf('DLV-001')).toBeLessThan(text.stdout.indexOf('DLV-002'));

    const json = await runCli(['list', '--json'], root);
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      deliveries: [
        { id: 'DLV-001', title: 'Student records', type: 'APPLICATION_INIT', state: 'REQUIREMENT', activity: 'REQUIREMENT', specCount: 0, completedSpecCount: 0 },
        { id: 'DLV-002', title: 'CSV export', type: 'FEATURE_CHANGE', state: 'REQUIREMENT', activity: 'REQUIREMENT', specCount: 0, completedSpecCount: 0 },
      ],
      invalid: [],
    });

    await mkdir(join(root, 'sdd/deliveries/DLV-999'), { recursive: true });
    await writeFile(join(root, 'sdd/deliveries/DLV-999/delivery.yaml'), 'not: [valid');
    await mkdir(join(root, 'sdd/deliveries/broken-dir'), { recursive: true });

    const resilientJson = await runCli(['list', '--json'], root);
    expect(resilientJson.exitCode).toBe(0);
    expect(JSON.parse(resilientJson.stdout)).toMatchObject({
      deliveries: [
        expect.objectContaining({ id: 'DLV-001' }),
        expect.objectContaining({ id: 'DLV-002' }),
      ],
      invalid: [
        expect.objectContaining({ id: 'DLV-999', code: 'INVALID_DELIVERY_METADATA' }),
        expect.objectContaining({ id: 'broken-dir', code: 'INVALID_DELIVERY_ID' }),
      ],
    });
    const resilientText = await runCli(['list'], root);
    expect(resilientText.exitCode).toBe(0);
    expect(resilientText.stdout).toContain('DLV-001 · Student records');
    expect(resilientText.stdout).toContain('Invalid Deliveries:');
    expect(resilientText.stdout).toContain('DLV-999');
  });

  it('rejects a Spec template without a Spec Pack ID', async () => {
    const root = await createRoot();
    await runCli(['new', 'DLV-001', '--title', 'Records', '--type', 'APPLICATION_INIT'], root);

    const result = await runCli(['template', 'spec', 'DLV-001'], root);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('requires --spec');
  });

  it('prints Plan, Spec Check, and Delivery Check templates through the CLI', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'FEATURE_CHANGE' });
    await service.decideDesign({ confirmation: 'cli-tty', deliveryId: 'DLV-001', required: false, reason: 'Small change', approvedBy: 'reviewer' });
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved');
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' });
    await service.createSpecPack({ deliveryId: 'DLV-001', id: 'SP-001', title: 'Records', acceptanceCriteria: ['AC-001'] });

    const plan = await runCli(['template', 'plan', 'DLV-001', '--spec', 'SP-001'], root);
    const specCheck = await runCli(['template', 'check', 'DLV-001', '--spec', 'SP-001'], root);
    const deliveryCheck = await runCli(['template', 'check', 'DLV-001'], root);
    const missingSpec = await runCli(['template', 'plan', 'DLV-001'], root);

    expect(plan.exitCode).toBe(0);
    expect(plan.stdout).toContain('#### Test');
    expect(plan.stdout).toContain('AC-001');
    expect(specCheck.exitCode).toBe(0);
    expect(specCheck.stdout).toContain('## Independent Review');
    expect(deliveryCheck.exitCode).toBe(0);
    expect(deliveryCheck.stdout).toContain('# Delivery Check');
    expect(missingSpec.exitCode).toBe(1);
    expect(missingSpec.stderr).toContain('requires --spec');

    // Invalid project config must fail loudly rather than silently falling back to Node checks.
    await mkdir(join(root, '.sdd'), { recursive: true });
    await writeFile(join(root, '.sdd/config.yaml'), 'version: 1\nexecution:\n  method: native\n  delegation: auto\nchecks:\n  test: [sh, -c, bad]\n  typecheck: [npm, run, typecheck]\n  build: [npm, run, build]\n');
    const invalidConfigPlan = await runCli(['template', 'plan', 'DLV-001', '--spec', 'SP-001'], root);
    expect(invalidConfigPlan.exitCode).toBe(1);
    expect(invalidConfigPlan.stderr).toContain('Invalid project configuration');
  });
});
